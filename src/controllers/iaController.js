// src/controllers/iaController.js
import { GoogleGenAI } from "@google/genai";
import { supabase } from "../config/supabase.js";
import {
  getPromptSistema,
  getPromptValidacaoFinal,
  MATRIZ_FUNDAMENTAL,
  MATRIZ_MEDIO
} from "../services/prompts.js";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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

    // Fallback caso a chave não seja encontrada na matriz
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

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [
      {
        role: "user",
        parts: [{ text: "Realize agora o cruzamento interdisciplinar rigoroso e gere o JSON de validação final contendo EXCLUSIVAMENTE as habilidades com >= 60% dos DHs." }]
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
// ROTA: CHAT PRINCIPAL (COLETA POR FORMULÁRIO)
// ==========================================
export async function chat(req, res, next) {
  try {
    const formulario_id = req.body.formulario_id || req.body.formularioId;
    const numAba = Number(req.body.aba) || 1;
    const mensagem_aluno = req.body.mensagem_aluno ?? req.body.mensagem ?? req.body.texto ?? "";

    if (!formulario_id || !numAba) {
      return res.status(400).json({ ok: false, mensagem: "formulario_id e aba são obrigatórios." });
    }

    const { data: form, error: errForm } = await supabase
      .from("formularios")
      .select("*")
      .eq("id", formulario_id)
      .single();

    if (errForm || !form) {
      return res.status(404).json({ ok: false, mensagem: "Formulário não encontrado." });
    }

    if (mensagem_aluno && String(mensagem_aluno).trim() !== "") {
      await supabase.from("mensagens_chat").insert([
        {
          formulario_id,
          aba: numAba,
          remetente: "aluno",
          texto: String(mensagem_aluno).trim()
        }
      ]);
    }

    const { data: historico, error: errHist } = await supabase
      .from("mensagens_chat")
      .select("*")
      .eq("formulario_id", formulario_id)
      .eq("aba", numAba)
      .order("id", { ascending: true });

    if (errHist) throw errHist;

    const systemInstruction = getPromptSistema(form.segmento, numAba);

    const contents = (historico || [])
      .filter(m => m.remetente === "ia" || m.remetente === "aluno")
      .map(msg => ({
        role: msg.remetente === "ia" ? "model" : "user",
        parts: [{ text: msg.texto }]
      }));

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

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents,
      config: {
        systemInstruction,
        temperature: 0.25
      }
    });

    const textoRespostaIA = response.text || "Desculpe, não consegui processar sua resposta. Pode repetir?";

    const fimFormulario =
      textoRespostaIA.includes("[FIM_FORMULARIO]") || textoRespostaIA.includes("[FIM_BLOCO]");

    const textoLimpoParaSalvar = textoRespostaIA
      .replace(/\[MATRIZ:[\s\S]*?\]/gi, "")
      .trim();

    await supabase.from("mensagens_chat").insert([
      {
        formulario_id,
        aba: numAba,
        remetente: "ia",
        texto: textoLimpoParaSalvar
      }
    ]);

    let validacaoFinal = null;
    if (fimFormulario && numAba === 8) {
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

    res.json({
      ok: true,
      resposta: textoParaTela,
      fim_bloco: fimFormulario,
      fim_formulario: fimFormulario,
      validacao_final: validacaoFinal
    });
  } catch (error) {
    next(error);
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
    res.json({ ok: true, validacao });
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

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{ role: "user", parts: [{ text: String(conteudo) }] }],
      config: {
        systemInstruction: `Você é o avaliador pedagógico da Nova EJA SESI (${segmento || "Ensino Médio"}). Analise de forma objetiva e sem usar LaTeX.`,
        temperature: 0.2
      }
    });

    res.json({ ok: true, resultado: response.text || "" });
  } catch (error) {
    next(error);
  }
}

// Alias de compatibilidade
export const responderChat = chat;