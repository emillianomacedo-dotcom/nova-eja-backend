// src/controllers/iaController.js
import { GoogleGenAI } from "@google/genai";
import { supabase } from "../config/supabase.js";
import {
  getPromptSistema,
  getPromptValidacaoFinal,
  MATRIZ_FUNDAMENTAL,
  MATRIZ_MEDIO
} from "../services/prompts.js";

let indiceChaveAtual = 0;

// Modelos atuais em ordem de prioridade (permite sobrescrever via GEMINI_MODEL no Render)
const MODELOS_FALLBACK = [
  process.env.GEMINI_MODEL,
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-2.5-flash-lite"
].filter(Boolean);

function obterListaChavesGemini() {
  const brutas =
    process.env.GEMINI_API_KEYS ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GEMINI_API_KEY ||
    process.env.API_KEY ||
    "";

  const lista = brutas
    .split(",")
    .map(k => k.trim())
    .filter(Boolean);

  if (lista.length === 0) {
    throw new Error(
      "Nenhuma chave encontrada nas variáveis de ambiente (GEMINI_API_KEYS / GEMINI_API_KEY)."
    );
  }
  return lista;
}

// Executa a chamada ao Gemini com rotação de chaves e fallback de modelo
async function gerarConteudoComFallback(params) {
  const chaves = obterListaChavesGemini();
  const total = chaves.length;
  const inicio = indiceChaveAtual % total;
  indiceChaveAtual = (indiceChaveAtual + 1) % total;

  let ultimoErro = null;

  for (const modelo of MODELOS_FALLBACK) {
    for (let i = 0; i < total; i++) {
      const idx = (inicio + i) % total;
      const apiKey = chaves[idx];
      try {
        const ai = new GoogleGenAI({ apiKey });
        return await ai.models.generateContent({
          ...params,
          model: modelo
        });
      } catch (err) {
        ultimoErro = err;
        const msg = err?.message || String(err);
        console.warn(`Falha [modelo=${modelo}, chave=#${idx + 1}/${total}]:`, msg);
        if (msg.includes("404") || msg.includes("NOT_FOUND")) {
          break;
        }
      }
    }
  }

  throw ultimoErro || new Error("Todas as chaves e modelos Gemini falharam.");
}

// Verifica se o aluno digitou comando para avançar de formulário
function ehComandoAvancar(texto = "") {
  const limpo = String(texto)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[!?.]+$/g, "")
    .trim()
    .toLowerCase();

  return ["avancar", "proximo", "proxima", "continuar", "seguir", "sim avancar"].includes(limpo);
}

// Mapeia quantos DHs cada habilidade possui na matriz oficial para validar matematicamente os >= 60%
function construirMapaTotalDH(matrizTexto) {
  const mapa = {};
  const linhas = matrizTexto.replace(/\r\n/g, "\n").split("\n");
  let areaAtual = "";
  let habAtual = "";

  for (const linhaRaw of linhas) {
    const linha = linhaRaw.trim();
    if (!linha) continue;

    if (linha.startsWith("[") && linha.endsWith("]")) {
      areaAtual = linha.replace(/[\[\]]/g, "").trim().toUpperCase();
      habAtual = "";
      continue;
    }

    const matchH = linha.match(/^(H\d+)\s*[–-]/i);
    if (matchH && areaAtual) {
      habAtual = matchH[1].toUpperCase();
      const chave = `${areaAtual}|${habAtual}`;
      if (!mapa[chave]) mapa[chave] = new Set();
      continue;
    }

    const matchDH = linha.match(/^(DH\d+)\s*[–-]/i);
    if (matchDH && areaAtual && habAtual) {
      const chave = `${areaAtual}|${habAtual}`;
      mapa[chave].add(matchDH[1].toUpperCase());
    }
  }

  const totais = {};
  for (const [chave, setDHs] of Object.entries(mapa)) {
    totais[chave] = setDHs.size;
  }
  return totais;
}

function normalizarNomeArea(areaBruta = "") {
  const a = areaBruta
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  if (a.includes("LINGUAG")) return "LINGUAGENS";
  if (a.includes("MATEMAT")) return "MATEMÁTICA";
  if (a.includes("NATUREZA")) return "CIÊNCIAS DA NATUREZA";
  if (a.includes("HUMANA")) return "CIÊNCIAS HUMANAS";
  return areaBruta.trim().toUpperCase();
}

export function filtrarHabilidadesAprovadas60(validacaoJson, segmento) {
  if (!validacaoJson || !Array.isArray(validacaoJson.habilidades_validadas)) {
    return validacaoJson;
  }

  const isMedio = segmento && segmento.toLowerCase().includes("médio");
  const matriz = isMedio ? MATRIZ_MEDIO : MATRIZ_FUNDAMENTAL;
  const mapaTotais = construirMapaTotalDH(matriz);

  const aprovadas = validacaoJson.habilidades_validadas.filter(item => {
    if (!item || !item.codigo || !item.area) return false;

    const textoItem = JSON.stringify(item).toLowerCase();
    if (
      textoItem.includes("não atinge") ||
      textoItem.includes("nao atinge") ||
      textoItem.includes("não atingiu") ||
      textoItem.includes("nao atingiu") ||
      textoItem.includes("não validada") ||
      textoItem.includes("nao validada") ||
      textoItem.includes("abaixo de")
    ) {
      return false;
    }

    const areaNorm = normalizarNomeArea(item.area);
    const codNorm = String(item.codigo).trim().toUpperCase();
    const chave = `${areaNorm}|${codNorm}`;

    const dhsLista = Array.isArray(item.dhs_atingidos)
      ? Array.from(new Set(item.dhs_atingidos.map(d => String(d).trim().toUpperCase()).filter(Boolean)))
      : [];

    const totalMatriz = mapaTotais[chave] || 0;

    if (totalMatriz > 0) {
      const atingidos = Math.min(dhsLista.length, totalMatriz);
      const razao = atingidos / totalMatriz;
      if (razao + 1e-9 < 0.6) {
        return false;
      }
      const pct = Math.round(razao * 1000) / 10;
      item.area = areaNorm;
      item.codigo = codNorm;
      item.dhs_atingidos = dhsLista;
      item.percentual_dh = `${pct}% (${atingidos}/${totalMatriz})`;
      return true;
    }

    const matchFracao = String(item.percentual_dh || "").match(/(\d+)\s*\/\s*(\d+)/);
    if (matchFracao) {
      const num = Number(matchFracao[1]);
      const den = Number(matchFracao[2]);
      if (den > 0 && num / den + 1e-9 < 0.6) return false;
    }

    return dhsLista.length > 0;
  });

  return {
    ...validacaoJson,
    habilidades_validadas: aprovadas
  };
}

// ==========================================
// FUNÇÃO EXPORTADA: VALIDAÇÃO INTERDISCIPLINAR FINAL (PÓS-8 FORMULÁRIOS)
// ==========================================
export async function executarValidacaoInterdisciplinar(formularioId) {
  const { data: form, error: errF } = await supabase
    .from("formularios")
    .select("*")
    .eq("id", formularioId)
    .single();

  if (errF || !form) throw new Error("Formulário não encontrado para validação final.");

  const { data: aluno } = await supabase
    .from("alunos")
    .select("nome_completo")
    .eq("id", form.aluno_id)
    .single();

  const { data: mensagens, error: errM } = await supabase
    .from("mensagens_chat")
    .select("*")
    .eq("formulario_id", formularioId)
    .order("id", { ascending: true });

  if (errM) throw errM;

  const titulosFormularios = {
    1: "Formulário 1: História da Minha Vida",
    2: "Formulário 2: Ocupações no Tempo Livre",
    3: "Formulário 3: Minhas Atividades Sociais",
    4: "Formulário 4: Principais Atividades Profissionais",
    5: "Formulário 5: Linguagens, Códigos e Suas Tecnologias",
    6: "Formulário 6: Matemática e Suas Tecnologias",
    7: "Formulário 7: Ciências da Natureza e Suas Tecnologias",
    8: "Formulário 8: Ciências Humanas e Suas Tecnologias"
  };

  let historicoConsolidado = "";
  for (let aba = 1; aba <= 8; aba++) {
    const msgsAba = (mensagens || []).filter(
      m => Number(m.aba) === aba && (m.remetente === "ia" || m.remetente === "aluno")
    );
    if (msgsAba.length === 0) continue;

    historicoConsolidado += `\n=== ${titulosFormularios[aba]} ===\n`;
    msgsAba.forEach(m => {
      const papel = m.remetente === "ia" ? "Tutor IA" : "Aluno(a)";
      const textoLimpo = m.texto
        .replace(/\[MATRIZ:[\s\S]*?\]|\[FIM_FORMULARIO\]|\[FIM_BLOCO\]/gi, "")
        .replace(/\*?\([^)]*clique no botão\s*\?\)\*?/gi, "")
        .trim();
      if (textoLimpo) {
        historicoConsolidado += `${papel}: ${textoLimpo}\n`;
      }
    });
  }

  const promptValidacao = getPromptValidacaoFinal(
    form.segmento,
    aluno?.nome_completo || "Estudante",
    historicoConsolidado
  );

  const response = await gerarConteudoComFallback({
    contents: [
      {
        role: "user",
        parts: [
          {
            text: "Realize agora o cruzamento interdisciplinar rigoroso e gere o JSON de validação final contendo EXCLUSIVAMENTE as habilidades com >= 60% dos DHs."
          }
        ]
      }
    ],
    config: {
      systemInstruction: promptValidacao,
      temperature: 0.1,
      responseMimeType: "application/json"
    }
  });

  let textoJson = (response.text || "{}").trim();
  textoJson = textoJson.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();

  let resultadoValidacaoBruto;
  try {
    resultadoValidacaoBruto = JSON.parse(textoJson);
  } catch (e) {
    resultadoValidacaoBruto = {
      resumo_geral: textoJson,
      habilidades_validadas: []
    };
  }

  const resultadoValidacao = filtrarHabilidadesAprovadas60(resultadoValidacaoBruto, form.segmento);

  const { data: existente } = await supabase
    .from("mensagens_chat")
    .select("id")
    .eq("formulario_id", formularioId)
    .eq("remetente", "validacao_final")
    .maybeSingle();

  if (existente) {
    await supabase
      .from("mensagens_chat")
      .update({ texto: JSON.stringify(resultadoValidacao) })
      .eq("id", existente.id);
  } else {
    await supabase.from("mensagens_chat").insert([
      {
        formulario_id: formularioId,
        aba: 8,
        remetente: "validacao_final",
        texto: JSON.stringify(resultadoValidacao)
      }
    ]);
  }

  return resultadoValidacao;
}

// ==========================================
// ROTA: CHAT PRINCIPAL (COM AVANÇO AUTOMÁTICO AO DIGITAR "AVANÇAR")
// ==========================================
export async function chat(req, res, next) {
  try {
    const body = req.body || {};
    const formulario_id = body.formulario_id || body.formularioId || body.id_formulario || null;
    let numAba = Number(body.aba || body.bloco || body.formulario || 1) || 1;
    const mensagem_aluno =
      body.mensagem_aluno ??
      body.mensagemAluno ??
      body.mensagem ??
      body.texto ??
      body.message ??
      "";

    let segmento = body.segmento || "Ensino Médio";
    let form = null;

    if (formulario_id) {
      const { data: formDb, error: errForm } = await supabase
        .from("formularios")
        .select("*")
        .eq("id", formulario_id)
        .maybeSingle();

      if (errForm) console.error("Erro ao buscar formulário:", errForm);
      if (formDb) {
        form = formDb;
        if (formDb.segmento) segmento = formDb.segmento;
      }
    }

    // Verifica se a aba enviada já foi encerrada anteriormente ou se o aluno digitou "Avançar"
    let avancouDeAba = false;
    if (formulario_id && numAba < 8) {
      const { data: ultimasMsgsAba } = await supabase
        .from("mensagens_chat")
        .select("*")
        .eq("formulario_id", formulario_id)
        .eq("aba", numAba)
        .order("id", { ascending: false })
        .limit(3);

      const abaJaEncerrada = (ultimasMsgsAba || []).some(
        m =>
          m.remetente === "ia" &&
          (String(m.texto).includes("[FIM_FORMULARIO]") || String(m.texto).includes("[FIM_BLOCO]"))
      );

      if (abaJaEncerrada || ehComandoAvancar(mensagem_aluno)) {
        numAba = numAba + 1;
        avancouDeAba = true;

        // Atualiza a aba atual na tabela formularios (caso a coluna exista)
        if (form) {
          const patchForm = {};
          if ("aba_atual" in form) patchForm.aba_atual = numAba;
          if ("etapa_atual" in form) patchForm.etapa_atual = numAba;
          if ("formulario_atual" in form) patchForm.formulario_atual = numAba;
          if (Object.keys(patchForm).length > 0) {
            await supabase.from("formularios").update(patchForm).eq("id", formulario_id);
          }
        }
      }
    } else if (!formulario_id && ehComandoAvancar(mensagem_aluno) && numAba < 8) {
      numAba = numAba + 1;
      avancouDeAba = true;
    }

    let contents = [];

    if (formulario_id) {
      // Só salva a mensagem do aluno se NÃO for apenas o comando "Avançar" de transição
      if (mensagem_aluno && String(mensagem_aluno).trim() !== "" && !avancouDeAba) {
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

    if (
      contents.length === 0 &&
      !avancouDeAba &&
      Array.isArray(body.historico) &&
      body.historico.length > 0
    ) {
      contents = body.historico
        .filter(m => m && (m.texto || m.text || m.content))
        .map(m => {
          const roleRaw = (m.role || m.remetente || "user").toLowerCase();
          const role =
            roleRaw === "ia" || roleRaw === "model" || roleRaw === "assistant" ? "model" : "user";
          const txt = m.texto || m.text || m.content;
          return { role, parts: [{ text: String(txt) }] };
        });
    }

    if (
      contents.length === 0 &&
      !avancouDeAba &&
      mensagem_aluno &&
      String(mensagem_aluno).trim() !== ""
    ) {
      contents.push({
        role: "user",
        parts: [{ text: String(mensagem_aluno).trim() }]
      });
    }

    // Abertura do formulário (inicial ou logo após o aluno digitar "Avançar")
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

    if (contents[0].role === "model") {
      contents.unshift({
        role: "user",
        parts: [{ text: `Iniciando Formulário ${numAba}.` }]
      });
    }

    const systemInstruction = getPromptSistema(segmento, numAba);

    const response = await gerarConteudoComFallback({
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

      // Se o formulário acabou de encerrar e ainda não é o 8, já registra o avanço de aba no banco
      if (fimFormulario && numAba < 8 && form) {
        const proximaAba = numAba + 1;
        const patchForm = {};
        if ("aba_atual" in form) patchForm.aba_atual = proximaAba;
        if ("etapa_atual" in form) patchForm.etapa_atual = proximaAba;
        if ("formulario_atual" in form) patchForm.formulario_atual = proximaAba;
        if (Object.keys(patchForm).length > 0) {
          await supabase.from("formularios").update(patchForm).eq("id", formulario_id);
        }
      }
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
      aba: numAba,
      aba_atual: numAba,
      avancou_aba: avancouDeAba,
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

// ==========================================
// ROTA: VALIDAÇÃO FINAL MANUAL / REPROCESSAMENTO
// ==========================================
export async function validarFinal(req, res, next) {
  try {
    const formulario_id =
      req.body?.formulario_id ||
      req.body?.formularioId ||
      req.params?.formularioId ||
      req.params?.id;

    if (!formulario_id) {
      return res.status(400).json({ ok: false, mensagem: "formulario_id é obrigatório." });
    }

    const validacao = await executarValidacaoInterdisciplinar(formulario_id);
    return res.json({ ok: true, validacao });
  } catch (error) {
    next(error);
  }
}

// ==========================================
// ROTA: ANÁLISE AVULSA DE TEXTO / RELATO
// ==========================================
export async function analisar(req, res, next) {
  try {
    const { texto, prompt, segmento } = req.body || {};
    const conteudo = texto || prompt;

    if (!conteudo) {
      return res.status(400).json({ ok: false, mensagem: "Texto para análise é obrigatório." });
    }

    const response = await gerarConteudoComFallback({
      contents: [{ role: "user", parts: [{ text: String(conteudo) }] }],
      config: {
        systemInstruction: `Você é o avaliador pedagógico da Nova EJA SESI (${segmento || "Ensino Médio"}). Analise de forma objetiva e sem usar LaTeX.`,
        temperature: 0.2
      }
    });

    return res.json({ ok: true, resultado: response.text || "" });
  } catch (error) {
    next(error);
  }
}

// Alias de compatibilidade
export const responderChat = chat;