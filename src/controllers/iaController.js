// ==========================================
// ROTA: CHAT PRINCIPAL (BLINDADO CONTRA QUALQUER FORMATO DO FRONTEND)
// ==========================================
export async function chat(req, res, next) {
  try {
    const body = req.body || {};
    const formulario_id = body.formulario_id || body.formularioId || body.id_formulario || null;
    const numAba = Number(body.aba || body.bloco || body.formulario || 1) || 1;
    const mensagem_aluno =
      body.mensagem_aluno ??
      body.mensagemAluno ??
      body.mensagem ??
      body.texto ??
      body.message ??
      "";

    let segmento = body.segmento || "Ensino Médio";
    let contents = [];

    // Caso 1: Frontend enviou formulario_id (fluxo com banco Supabase)
    if (formulario_id) {
      const { data: form, error: errForm } = await supabase
        .from("formularios")
        .select("*")
        .eq("id", formulario_id)
        .maybeSingle();

      if (errForm) {
        console.error("Erro ao buscar formulário:", errForm);
      }

      if (form && form.segmento) {
        segmento = form.segmento;
      }

      if (mensagem_aluno && String(mensagem_aluno).trim() !== "") {
        const { error: errInsAluno } = await supabase.from("mensagens_chat").insert([
          {
            formulario_id,
            aba: numAba,
            remetente: "aluno",
            texto: String(mensagem_aluno).trim()
          }
        ]);
        if (errInsAluno) console.error("Erro ao salvar msg aluno:", errInsAluno);
      }

      const { data: historicoDb, error: errHist } = await supabase
        .from("mensagens_chat")
        .select("*")
        .eq("formulario_id", formulario_id)
        .eq("aba", numAba)
        .order("id", { ascending: true });

      if (errHist) {
        console.error("Erro ao buscar histórico:", errHist);
      } else if (Array.isArray(historicoDb)) {
        contents = historicoDb
          .filter(m => (m.remetente === "ia" || m.remetente === "aluno") && m.texto)
          .map(msg => ({
            role: msg.remetente === "ia" ? "model" : "user",
            parts: [{ text: String(msg.texto) }]
          }));
      }
    }

    // Caso 2: Frontend enviou o array 'historico' diretamente no body (ou banco ainda vazio)
    if (contents.length === 0 && Array.isArray(body.historico) && body.historico.length > 0) {
      contents = body.historico
        .filter(m => m && (m.texto || m.text || m.content))
        .map(m => {
          const roleRaw = (m.role || m.remetente || "user").toLowerCase();
          const role = roleRaw === "ia" || roleRaw === "model" || roleRaw === "assistant" ? "model" : "user";
          const txt = m.texto || m.text || m.content;
          return { role, parts: [{ text: String(txt) }] };
        });
    }

    // Se ainda estiver vazio e veio uma mensagem do aluno, adiciona ao contents
    if (contents.length === 0 && mensagem_aluno && String(mensagem_aluno).trim() !== "") {
      contents.push({
        role: "user",
        parts: [{ text: String(mensagem_aluno).trim() }]
      });
    }

    // Primeira abertura do formulário (sem histórico ainda)
    if (contents.length === 0) {
      contents.push({
        role: "user",
        parts: [
          {
            text: `Olá, estou pronto para iniciar o Formulário ${numAba}. Apresente apenas a primeira pergunta oficial deste formulário ipsis litteris.`
          }
        ]
      });
    }

    // Garante que o Gemini receba turnos válidos (não pode começar com 'model')
    if (contents[0].role === "model") {
      contents.unshift({
        role: "user",
        parts: [{ text: `Iniciando Formulário ${numAba}.` }]
      });
    }

    const systemInstruction = getPromptSistema(segmento, numAba);

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents,
      config: {
        systemInstruction,
        temperature: 0.25
      }
    });

    const textoRespostaIA =
      response?.text || "Olá! Vamos começar. Pode me contar um pouco sobre você?";

    const fimFormulario =
      textoRespostaIA.includes("[FIM_FORMULARIO]") || textoRespostaIA.includes("[FIM_BLOCO]");

    const textoLimpoParaSalvar = textoRespostaIA
      .replace(/\[MATRIZ:[\s\S]*?\]/gi, "")
      .trim();

    if (formulario_id) {
      const { error: errInsIA } = await supabase.from("mensagens_chat").insert([
        {
          formulario_id,
          aba: numAba,
          remetente: "ia",
          texto: textoLimpoParaSalvar
        }
      ]);
      if (errInsIA) console.error("Erro ao salvar msg IA:", errInsIA);
    }

    let validacaoFinal = null;
    if (fimFormulario && numAba === 8 && formulario_id) {
      await supabase
        .from("formularios")
        .update({ status: "concluido" })
        .eq("id", formulario_id);

      try {
        validacaoFinal = await executarValidacaoInterdisciplinar(formulario_id);
      } catch (errVal) {
        console.error("Erro na validação interdisciplinar final:", errVal);
      }
    }

    const textoParaTela = textoLimpoParaSalvar
      .replace(/\[FIM_FORMULARIO\]|\[FIM_BLOCO\]/gi, "")
      .trim();

    return res.json({
      ok: true,
      resposta: textoParaTela,
      texto: textoParaTela,
      fim_bloco: fimFormulario,
      fim_formulario: fimFormulario,
      validacao_final: validacaoFinal
    });
  } catch (error) {
    console.error("ERRO DETALHADO EM /api/ia/chat:", error);
    return res.status(500).json({
      ok: false,
      mensagem: "Erro ao processar resposta da IA.",
      detalhe: error?.message || String(error)
    });
  }
}