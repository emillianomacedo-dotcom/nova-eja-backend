// src/routes/admin.js
import { Router } from "express";
import { supabase } from "../config/supabase.js";
import { MATRIZ_FUNDAMENTAL, MATRIZ_MEDIO } from "../services/prompts.js";
import {
  executarValidacaoInterdisciplinar,
  filtrarHabilidadesAprovadas60
} from "../controllers/iaController.js";
import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";

const router = Router();

// Converte fórmulas LaTeX e ruídos de codificação em texto limpo e legível para PDFKit
function limparFormatacaoParaPDF(texto = "") {
  return String(texto)
    // Remove blocos de metadados internos
    .replace(/\[MATRIZ:[\s\S]*?\]|\[FIM_FORMULARIO\]|\[FIM_BLOCO\]/gi, "")
    .replace(/^[^\n"]*"\}\}\]\s*/g, "")
    .replace(/\*?\([^)]*clique no botão\s*\?\)\*?/gi, "")
    // Remove ruídos específicos de codificação/OCR
    .replace(/\$0=[bp]\$/gi, "")
    .replace(/TMR\s+[^\n:]+:\s*/gi, "")
    .replace(/\$TMR>[^$]+\$/gi, "")
    // Converte LaTeX comum para símbolos Unicode limpos
    .replace(/\\text\{([^}]*)\}/g, "$1")
    .replace(/\\mathbf\{([^}]*)\}/g, "$1")
    .replace(/\\sqrt\{([^}]*)\}/g, "√$1")
    .replace(/\^\{2\}|\^2/g, "²")
    .replace(/\^\{3\}|\^3/g, "³")
    .replace(/\^\{\\circ\}|\^\\circ/g, "°")
    .replace(/\\times/g, "×")
    .replace(/\\div/g, "÷")
    .replace(/\\approx/g, "≈")
    .replace(/R\\\$/g, "R$")
    .replace(/\\\(|\\\)|\\\[|\\\]/g, "")
    .replace(/\$([^$]+)\$/g, "$1")
    .replace(/\*\*/g, "")
    // Limpa comandos isolados anexados ao fim/meio de respostas do aluno
    .replace(/\s*\|\s*(?:pode\s+finalizar|finalizar|j[áa]\s+respondi)\s*$/i, "")
    .replace(/^(?:finalizar|pode\s+finalizar)\s*\|\s*/i, "")
    .replace(/\s+(?:pode\s+finalizar|finalizar)\s*$/i, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// Função auxiliar: busca o formulário mais recente do aluno que realmente possui mensagens gravadas
async function buscarFormularioPrincipalDoAluno(alunoId) {
  const { data: listaForms, error } = await supabase
    .from("formularios")
    .select("*")
    .eq("aluno_id", alunoId)
    .order("id", { ascending: false });

  if (error) throw error;
  if (!listaForms || listaForms.length === 0) return null;

  for (const f of listaForms) {
    const { count } = await supabase
      .from("mensagens_chat")
      .select("id", { count: "exact", head: true })
      .eq("formulario_id", f.id);

    if (count && count > 0) {
      return f;
    }
  }

  return listaForms[0];
}

// 1. Listar todos os alunos (inclui perfil PcD e status de tradução dos vídeos em LIBRAS)
router.get("/alunos", async (req, res, next) => {
  try {
    const { data: alunos, error: errA } = await supabase
      .from("alunos")
      .select("*")
      .order("nome_completo");

    if (errA) throw errA;

    const { data: formularios, error: errF } = await supabase
      .from("formularios")
      .select("aluno_id, turma, segmento, id, status")
      .order("id", { ascending: false })
      .limit(10000);

    if (errF) throw errF;

    const { data: msgsLibras, error: errL } = await supabase
      .from("mensagens_chat")
      .select("formulario_id, texto")
      .eq("remetente", "video_libras")
      .limit(10000);

    if (errL) throw errL;

    const { data: msgsForms } = await supabase
      .from("mensagens_chat")
      .select("formulario_id")
      .limit(50000);

    const contagemMsgsPorForm = {};
    (msgsForms || []).forEach(m => {
      contagemMsgsPorForm[m.formulario_id] = (contagemMsgsPorForm[m.formulario_id] || 0) + 1;
    });

    const totalLibrasPorForm = {};
    const pendentesLibrasPorForm = {};

    (msgsLibras || []).forEach(m => {
      totalLibrasPorForm[m.formulario_id] = (totalLibrasPorForm[m.formulario_id] || 0) + 1;
      let traduzido = false;
      try {
        const parsed = JSON.parse(m.texto);
        traduzido = Boolean(parsed.traducao_interprete && parsed.traducao_interprete.trim());
      } catch (e) {}
      if (!traduzido) {
        pendentesLibrasPorForm[m.formulario_id] = (pendentesLibrasPorForm[m.formulario_id] || 0) + 1;
      }
    });

    const alunosFormatados = alunos.map(aluno => {
      const formsDoAluno = formularios.filter(f => f.aluno_id === aluno.id);
      const formComProgresso = formsDoAluno.find(f => (contagemMsgsPorForm[f.id] || 0) > 0) || formsDoAluno[0];

      let qtdVideos = 0;
      let qtdPendentes = 0;
      formsDoAluno.forEach(f => {
        qtdVideos += totalLibrasPorForm[f.id] || 0;
        qtdPendentes += pendentesLibrasPorForm[f.id] || 0;
      });

      const tipoDef = aluno.tipo_deficiencia || "Nenhuma";
      const ehSurdo = tipoDef.toLowerCase() === "surdo";

      return {
        id: aluno.id,
        nome_completo: aluno.nome_completo,
        cpf: aluno.cpf,
        tipo_deficiencia: tipoDef,
        acesso_bloqueado: aluno.acesso_bloqueado,
        turma: formComProgresso ? formComProgresso.turma : "Sem turma",
        segmento: formComProgresso ? formComProgresso.segmento : "Não informado",
        status_formulario: formComProgresso ? formComProgresso.status : "em_andamento",
        tem_libras: qtdVideos > 0,
        qtd_videos_libras: qtdVideos,
        videos_libras_pendentes: qtdPendentes,
        libras_concluido: !ehSurdo || qtdPendentes === 0
      };
    });

    res.set("Cache-Control", "no-store");
    res.json({ ok: true, alunos: alunosFormatados });
  } catch (e) { next(e); }
});

// 2. Bloquear/Desbloquear aluno
router.put("/alunos/:id/bloquear", async (req, res, next) => {
  try {
    const { id } = req.params;
    const { bloqueado } = req.body;
    const { data, error } = await supabase
      .from("alunos")
      .update({ acesso_bloqueado: bloqueado })
      .eq("id", id)
      .select()
      .single();
    if (error) throw error;
    res.json({ ok: true, aluno: data });
  } catch (e) { next(e); }
});

// 3. Buscar relatório (JSON)
router.get("/alunos/:id/relatorio", async (req, res, next) => {
  try {
    const { id } = req.params;
    const form = await buscarFormularioPrincipalDoAluno(id);

    if (!form) return res.json({ ok: true, mensagens: [], formulario: null, matriz: null });

    const { data: mensagens, error: errM } = await supabase
      .from("mensagens_chat")
      .select("*")
      .eq("formulario_id", form.id)
      .order("id");

    if (errM) throw errM;

    const isMedio = form.segmento && form.segmento.toLowerCase().includes("médio");
    const matriz = isMedio ? MATRIZ_MEDIO : MATRIZ_FUNDAMENTAL;

    const mensagensFiltradas = (mensagens || [])
      .filter(
        m => m.remetente !== "auditoria_camera" &&
             m.remetente !== "sistema_auditoria" &&
             m.remetente !== "video_libras"
      )
      .map(m => ({
        ...m,
        texto: limparFormatacaoParaPDF(m.texto)
      }));

    res.json({ ok: true, mensagens: mensagensFiltradas, formulario: form, matriz: matriz });
  } catch (e) { next(e); }
});

// 3.1 Listar vídeos gravados em LIBRAS pelo estudante + pergunta da IA + traduções do intérprete
router.get("/alunos/:id/videos-libras", async (req, res, next) => {
  try {
    const { id } = req.params;

    const { data: listaForms, error: errF } = await supabase
      .from("formularios")
      .select("id")
      .eq("aluno_id", id)
      .order("id", { ascending: false });

    if (errF) throw errF;
    if (!listaForms || listaForms.length === 0) {
      return res.json({ ok: true, videos: [] });
    }

    const idsFormularios = listaForms.map(f => f.id);

    const { data: todasMsgs, error: errM } = await supabase
      .from("mensagens_chat")
      .select("*")
      .in("formulario_id", idsFormularios)
      .in("remetente", ["ia", "video_libras"])
      .order("id", { ascending: true });

    if (errM) throw errM;

    const videos = [];

    (todasMsgs || []).forEach((r, idx) => {
      if (r.remetente !== "video_libras") return;

      try {
        const parsed = JSON.parse(r.texto);

        let perguntaIA = "Pergunta inicial do formulário";
        for (let i = idx - 1; i >= 0; i--) {
          const anterior = todasMsgs[i];
          if (
            anterior.remetente === "ia" &&
            anterior.formulario_id === r.formulario_id &&
            Number(anterior.aba) === Number(r.aba)
          ) {
            perguntaIA = limparFormatacaoParaPDF(anterior.texto);
            break;
          }
        }

        videos.push({
          id: r.id,
          formulario_id: r.formulario_id,
          aba: Number(r.aba) || 1,
          pergunta_ia: perguntaIA,
          duracao_segundos: parsed.duracao_segundos || 0,
          data_hora: parsed.data_hora || null,
          video: parsed.video || null,
          traducao_interprete: parsed.traducao_interprete || "",
          nome_interprete: parsed.nome_interprete || "",
          data_traducao: parsed.data_traducao || null
        });
      } catch (e) {}
    });

    res.set("Cache-Control", "no-store");
    res.json({ ok: true, videos });
  } catch (e) { next(e); }
});

// 3.2 Salvar tradução / transcrição oficial do Intérprete de LIBRAS
router.post("/alunos/:id/videos-libras/:mensagemId/traducao", async (req, res, next) => {
  try {
    const { mensagemId } = req.params;
    const { traducao_interprete, nome_interprete } = req.body;

    if (!traducao_interprete || !traducao_interprete.trim()) {
      return res.status(400).json({ ok: false, mensagem: "Informe o texto da tradução em Português." });
    }

    const { data: registro, error: errGet } = await supabase
      .from("mensagens_chat")
      .select("*")
      .eq("id", mensagemId)
      .eq("remetente", "video_libras")
      .single();

    if (errGet || !registro) {
      return res.status(404).json({ ok: false, mensagem: "Vídeo em LIBRAS não encontrado." });
    }

    const parsed = JSON.parse(registro.texto);
    parsed.traducao_interprete = traducao_interprete.trim();
    parsed.nome_interprete = (nome_interprete || "Intérprete de LIBRAS - SESI").trim();
    parsed.data_traducao = new Date().toISOString();

    const { error: errUpd } = await supabase
      .from("mensagens_chat")
      .update({ texto: JSON.stringify(parsed) })
      .eq("id", mensagemId);

    if (errUpd) throw errUpd;

    try {
      const { data: valExistente } = await supabase
        .from("mensagens_chat")
        .select("id")
        .eq("formulario_id", registro.formulario_id)
        .eq("remetente", "validacao_final")
        .maybeSingle();

      if (valExistente) {
        await executarValidacaoInterdisciplinar(registro.formulario_id);
      }
    } catch (e) {
      console.warn("Aviso ao atualizar validação interdisciplinar após tradução Libras:", e.message);
    }

    res.json({ ok: true, mensagem: "Tradução registrada com sucesso!" });
  } catch (e) { next(e); }
});

// 4. Gerar PDF (com bloqueio caso o estudante Surdo tenha vídeos em LIBRAS pendentes de tradução)
router.get("/alunos/:id/relatorio.pdf", async (req, res, next) => {
  try {
    const { id } = req.params;
    const form = await buscarFormularioPrincipalDoAluno(id);

    if (!form) return res.status(404).json({ ok: false, mensagem: "Formulário não encontrado" });

    const { data: mensagens, error: errM } = await supabase
      .from("mensagens_chat")
      .select("*")
      .eq("formulario_id", form.id)
      .order("id");

    if (errM) throw errM;

    const { data: aluno, error: errA } = await supabase
      .from("alunos")
      .select("*")
      .eq("id", form.aluno_id)
      .single();

    if (errA) throw errA;

    const ehSurdo = (aluno.tipo_deficiencia || "").toLowerCase() === "surdo";
    if (ehSurdo) {
      const videosLibras = (mensagens || []).filter(m => m.remetente === "video_libras");
      const pendentes = videosLibras.filter(v => {
        try {
          const p = JSON.parse(v.texto);
          return !(p.traducao_interprete && p.traducao_interprete.trim());
        } catch (e) {
          return true;
        }
      });

      if (pendentes.length > 0) {
        return res.status(400).send(
          `Geração de PDF bloqueada: existem ${pendentes.length} vídeo(s) em LIBRAS aguardando tradução oficial do intérprete no Painel do Coordenador.`
        );
      }
    }

    const mensagensConversa = (mensagens || []).filter(
      m => m.remetente === "ia" || m.remetente === "aluno"
    );
    const registroValidacao = (mensagens || []).find(m => m.remetente === "validacao_final");
    let validacaoFinal = null;

    if (registroValidacao) {
      try {
        const parsedVal = JSON.parse(registroValidacao.texto);
        validacaoFinal = filtrarHabilidadesAprovadas60(parsedVal, form.segmento);
      } catch (e) {}
    } else if (mensagensConversa.length > 0) {
      try {
        validacaoFinal = await executarValidacaoInterdisciplinar(form.id);
      } catch (e) {
        console.warn("Aviso ao executar validação final sob demanda para o PDF:", e.message);
      }
    }

    const isMedio = form.segmento && form.segmento.toLowerCase().includes("médio");
    const matrizCompleta = isMedio ? MATRIZ_MEDIO : MATRIZ_FUNDAMENTAL;

    const doc = new PDFDocument({ margin: 50, size: 'A4' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Relatorio_RDS_${aluno.nome_completo.replace(/\s+/g, '_')}.pdf`);

    doc.pipe(res);

    // --- CAPA ---
    const logoPath = path.join(process.cwd(), "icons", "logo-sesi.png");
    const logoTop = 50;
    const logoWidth = 120;
    const logoX = (doc.page.width - logoWidth) / 2;

    if (fs.existsSync(logoPath)) {
      const img = doc.openImage(logoPath);
      const logoHeight = (img.height / img.width) * logoWidth;
      doc.image(logoPath, logoX, logoTop, { width: logoWidth });
      doc.y = logoTop + logoHeight + 20;
    } else {
      doc.fontSize(10).text("[Logo SESI não encontrada]", { align: 'center' });
      doc.moveDown(2);
    }

    doc.fontSize(16).fillColor('black').text('SESI - SERVIÇO SOCIAL DA INDÚSTRIA', { align: 'center' });
    doc.fontSize(12).text('Departamento Regional da Paraíba', { align: 'center' });
    doc.fontSize(12).text('Gerência de Educação', { align: 'center' });
    doc.fontSize(12).text('Unidade: Escola SESI Prata', { align: 'center' });
    doc.moveDown(2);

    doc.fontSize(24).fillColor('black').text('Relatório RDS', { align: 'center' });
    doc.fontSize(18).text('Reconhecimento de Saberes', { align: 'center' });
    doc.moveDown(2);

    doc.fontSize(14).text(aluno.nome_completo, { align: 'center' });
    doc.fontSize(12).text(`CPF: ${aluno.cpf}`, { align: 'center' });
    doc.fontSize(12).text(`Etapa: ${form.segmento}`, { align: 'center' });
    doc.fontSize(12).text(`Data: ${new Date().toLocaleDateString('pt-BR')}`, { align: 'center' });

    doc.moveDown(4);

    doc.fontSize(10).fillColor('#555').text('SESI · Nova EJA · Reconhecimento de Saberes · v3.0', { align: 'center' });
    doc.fontSize(8).text('Desenvolvido por Emilliano Gabriel Macêdo - Pedagogo / Supervisor Pedagógico', { align: 'center' });

    doc.addPage();

    // --- PÁGINA 2: PARECER INTERDISCIPLINAR FINAL (REGRA DOS 60% DE DH) ---
    doc.x = 50;
    doc.fillColor('black').fontSize(12).text('Relatório de Reconhecimento de Saberes', { align: 'center', width: 495 });
    doc.moveDown();
    doc.fontSize(10).text(`Nome: ${aluno.nome_completo}`, 50, doc.y, { width: 495 });
    doc.text(`CPF: ${aluno.cpf}`, 50, doc.y, { width: 495 });
    doc.text(`Turma: ${form.turma || "Não informada"}`, 50, doc.y, { width: 495 });
    doc.text(`Etapa: ${form.segmento}`, 50, doc.y, { width: 495 });
    if (aluno.tipo_deficiencia && aluno.tipo_deficiencia !== "Nenhuma") {
      doc.text(`Acessibilidade / PcD: ${aluno.tipo_deficiencia}`, 50, doc.y, { width: 495 });
    }
    doc.text(`Status: ${form.status === "concluido" ? "Concluído" : "Em andamento"}`, 50, doc.y, { width: 495 });
    doc.moveDown();

    doc.fontSize(11).fillColor('#0057b8').text('Validação Interdisciplinar Final (Critério Mínimo: 60% dos DHs):', 50, doc.y, { underline: true, width: 495 });
    doc.moveDown(0.5);
    doc.fillColor('black');

    if (validacaoFinal) {
      if (validacaoFinal.resumo_geral) {
        doc.fontSize(10).text(`Parecer Técnico: ${limparFormatacaoParaPDF(validacaoFinal.resumo_geral)}`, 50, doc.y, { width: 495 });
        doc.moveDown();
      }

      const habsValidadas = Array.isArray(validacaoFinal.habilidades_validadas)
        ? validacaoFinal.habilidades_validadas
        : [];

      if (habsValidadas.length > 0) {
        habsValidadas.forEach((h, idx) => {
          if (doc.y > doc.page.height - 130) {
            doc.addPage();
          }

          const tituloHab = limparFormatacaoParaPDF(
            `${idx + 1}. Área: ${h.area} | Habilidade: ${h.codigo}${h.descricao_habilidade ? ` – ${h.descricao_habilidade}` : ""}`
          );

          doc.fontSize(10).fillColor('#0057b8').text(tituloHab, 50, doc.y, { width: 495 });
          doc.moveDown(0.2);
          doc.fillColor('black').fontSize(9.5);

          if (h.dhs_atingidos || h.percentual_dh) {
            const listaDH = Array.isArray(h.dhs_atingidos) ? h.dhs_atingidos.join(", ") : (h.dhs_atingidos || "");
            const linhaDH = limparFormatacaoParaPDF(
              `• DHs Comprovados: ${listaDH}${h.percentual_dh ? ` (${h.percentual_dh})` : ""}`
            );
            doc.text(linhaDH, 50, doc.y, { width: 495 });
          }

          doc.text(`• Quem: ${limparFormatacaoParaPDF(h.quem || aluno.nome_completo)}`, 50, doc.y, { width: 495 });
          doc.text(`• Onde (Evidência Literal): ${limparFormatacaoParaPDF(h.onde || "Não especificado")}`, 50, doc.y, { width: 495 });
          doc.text(`• Por quê (Justificativa Técnica): ${limparFormatacaoParaPDF(h.porque || "Não especificado")}`, 50, doc.y, { width: 495 });
          doc.moveDown(0.7);
        });
      } else {
        doc.fontSize(10).fillColor('#555').text(
          'Nenhuma habilidade atingiu o critério mínimo obrigatório de 60% dos Detalhamentos de Habilidade (DH) com evidência textual explícita nos 8 formulários.',
          50,
          doc.y,
          { width: 495 }
        );
        doc.fillColor('black');
      }
    } else {
      doc.fontSize(10).fillColor('#555').text('Validação final ainda não processada.', 50, doc.y, { width: 495 });
      doc.fillColor('black');
    }

    doc.addPage();

    // --- RELATOS POR FORMULÁRIO (Fonte 10, Vínculo à Questão Oficial e Checkboxes) ---
    doc.x = 50;
    doc.fontSize(11).fillColor('#0057b8').text('Relatos de Experiência por Formulário:', 50, doc.y, { underline: true, width: 495 });
    doc.fillColor('black');
    doc.moveDown();

    const formulariosAgrupados = {};
    const videosLibrasPorAba = {};

    (mensagens || []).forEach(msg => {
      if (msg.remetente === "video_libras") {
        try {
          const parsed = JSON.parse(msg.texto);
          const abaNum = Number(msg.aba) || 1;
          if (!videosLibrasPorAba[abaNum]) videosLibrasPorAba[abaNum] = [];
          videosLibrasPorAba[abaNum].push(parsed);
        } catch (e) {}
        return;
      }

      if (
        msg.remetente === "validacao_final" ||
        msg.remetente === "auditoria_camera" ||
        msg.remetente === "sistema_auditoria"
      ) return;

      if (!formulariosAgrupados[msg.aba]) formulariosAgrupados[msg.aba] = [];
      formulariosAgrupados[msg.aba].push(msg);
    });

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

    const extrairCompetenciasEHabilidades = (matriz, area) => {
      const matrizNormalizada = matriz.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const regexArea = new RegExp(`(?:\\[${area}\\]|${area}\\s*\\n)([\\s\\S]*?)(?=\\[|$)`, 'i');
      const match = matrizNormalizada.match(regexArea);
      if (!match) return [];

      const linhas = match[1].split('\n').map(l => l.trim()).filter(l => l);
      const competencias = [];
      let competenciaAtual = null;

      linhas.forEach(linha => {
        if (linha.startsWith('C')) {
          competenciaAtual = { titulo: linha, habilidades: [] };
          competencias.push(competenciaAtual);
        } else if (linha.startsWith('H') && competenciaAtual) {
          competenciaAtual.habilidades.push(linha);
        }
      });

      return competencias;
    };

    const ehMensagemEncerramentoIA = (textoBruto, textoLimpo) => {
      const t = textoLimpo.toLowerCase();
      return (
        textoBruto.includes("[FIM_FORMULARIO]") ||
        textoBruto.includes("[FIM_BLOCO]") ||
        t.includes("vamos seguir para o próximo formulário") ||
        t.includes("vamos seguir para o formul") ||
        t.includes("você completou todas as perguntas") ||
        t.includes("para encerrar este bloco") ||
        t.includes("para encerrar este formulário") ||
        t.includes("confirme textualmente que não tem mais nada") ||
        t.includes("estamos no bloco") ||
        (t.includes("formulário") && t.includes("concluído")) ||
        t.startsWith("concluído!")
      );
    };

    const ehComandoDeTransicao = (texto) => {
      const t = texto.toLowerCase().replace(/[*_➡️.!?]/g, "").trim();
      return /^(avançar|avancar|avavcar|avanar|avancr|prosseguir|seguir|seguinte|continuar|próxima etapa|proxima etapa|próximo formulário|proximo formulario|próximo bloco|proximo bloco|próximo|proximo|pode ir|ir para o próximo|ir para o proximo|podemos prosseguir|pode prosseguir|podemos encerra|podemos encerrar|acabou|é só isso|e so isso|não tenho mais nada|nao tenho mais nada|pode finalizar|finalizar|já respondi|ja respondi)$/.test(t);
    };

    const ehPedidoDeExplicacao = (texto) => {
      const t = texto.toLowerCase().trim();
      return (
        t.startsWith("não entendi bem esta pergunta") ||
        t.startsWith("nao entendi bem esta pergunta") ||
        t === "não entendi" ||
        t === "nao entendi" ||
        t === "explica melhor" ||
        t === "pode explicar?" ||
        t === "não entendi a pergunta" ||
        t === "nao entendi a pergunta"
      );
    };

    const detectarNovaQuestaoOficial = (textoLimpo, abaNum, jaTemRespostaNaAtual) => {
      const t = textoLimpo.trim();

      const ehSondagemExplicita = /^(para que (?:possamos|eu possa|a banca possa)|poderia detalhar|pode dar um exemplo|como você fez|como foi essa situação|pode me contar|explique melhor|me conte um pouco mais|em qual situação|como funciona isso|pode ser qualquer uma|por exemplo[,:]?\s+na nossa|que bom!|entendi\.|compreendo\.)/i.test(t);
      if (ehSondagemExplicita && !t.includes('"') && !t.includes('“')) {
        return false;
      }

      if (t.includes('"') || t.includes('“') || /sou capaz de\b/i.test(t)) {
        return true;
      }

      if (
        abaNum === 1 &&
        /(de onde|quem sou|quem é você|como sou|como você se|estou aqui|trouxe você até aqui|o que eu espero|o que você espera|como serei|amanhã me vejo|no futuro|tenho dúvidas|alguma dúvida|reconhecimento de saberes)/i.test(t)
      ) {
        return true;
      }

      if (
        abaNum === 2 &&
        /(o que eu mais gosto|o que você mais gosta|o que não gosto|o que você não gosta|se eu tivesse mais tempo|se você tivesse mais tempo|gasto a maior parte|gasta a maior parte)/i.test(t)
      ) {
        return true;
      }

      if (
        abaNum === 3 &&
        /(você participa|o que aprendi|exerço alguma|participo de modo|ajudo no diálogo|participo de questões|colaboro na defesa|assumo responsabilidades|participo de iniciativas|coordeno projetos|adapto-me|tento compreender|relaciono-me no trabalho|cumpro as regras|recorro a instituições|sou sindicalizado|trabalho em equipe)/i.test(t)
      ) {
        return true;
      }

      if (
        abaNum === 4 &&
        /(tem experiência profissional|onde você já trabalhou|data de entrada|data de admissão|profissão|empresa|atividades realizadas|rotina|principais tarefas|satisfação|satisfeito|insatisfação|insatisfeito|o que aprendeu|conserva até hoje|mais algum registro|outra experiência)/i.test(t)
      ) {
        return true;
      }

      if (
        abaNum >= 5 &&
        /^(?:para começarmos[,:]?\s+)?você\s+(?:já\s+|costuma\s+|compreende|consegue|sabe\s+como|percebe|identifica|conhece|apoia|relaciona|demonstra|entende|avalia|descreve|associa|explica|diferencia|reconhece|localiza)/i.test(t)
      ) {
        return true;
      }

      if (!jaTemRespostaNaAtual) {
        return true;
      }

      return false;
    };

    for (let i = 1; i <= 8; i++) {
      if (formulariosAgrupados[i] && formulariosAgrupados[i].length > 0) {
        doc.fontSize(10).fillColor('#0057b8').text(titulosFormularios[i], 50, doc.y, { underline: true, width: 495 });
        doc.fillColor('black');
        doc.moveDown(0.5);

        let questaoOficialAtual = "";
        let aguardandoExplicacao = false;
        let emMensagemDeEncerramento = false;
        let indiceVideoAba = 0;
        const listaVideosAba = videosLibrasPorAba[i] || [];

        const paresQuestaoResposta = [];
        let parAtual = null;

        formulariosAgrupados[i].forEach(msg => {
          const teveAvisoAjuda = /\([^)]*clique no botão\s*\?\)/i.test(msg.texto);

          const textoLimpo = limparFormatacaoParaPDF(msg.texto);
          if (!textoLimpo) return;

          if (msg.remetente === 'ia') {
            if (ehMensagemEncerramentoIA(msg.texto, textoLimpo)) {
              emMensagemDeEncerramento = true;
              return;
            }

            emMensagemDeEncerramento = false;

            const matchEmenda = textoLimpo.match(/(?:após\s+ess[ae]\s+(?:resposta|reflexão)|respondendo\s+a\s+isso)[^"]*(["“][\s\S]+["”])/i);
            const jaTemResposta = Boolean(parAtual && parAtual.respostas.length > 0);
            const ehNovaQuestao =
              teveAvisoAjuda ||
              Boolean(matchEmenda) ||
              detectarNovaQuestaoOficial(textoLimpo, i, jaTemResposta);

            if (aguardandoExplicacao && questaoOficialAtual) {
              aguardandoExplicacao = false;
            } else if (matchEmenda) {
              questaoOficialAtual = matchEmenda[1].trim();
              parAtual = null;
            } else if (ehNovaQuestao) {
              questaoOficialAtual = textoLimpo;
              parAtual = null;
            }
          } else if (msg.remetente === 'aluno') {
            if (ehComandoDeTransicao(textoLimpo)) {
              return;
            }
            if (emMensagemDeEncerramento) {
              return;
            }
            if (ehPedidoDeExplicacao(textoLimpo)) {
              aguardandoExplicacao = true;
              return;
            }

            let textoRespostaFormatado = textoLimpo;
            if (textoLimpo.startsWith("[Vídeo em LIBRAS enviado pelo estudante")) {
              const videoInfo = listaVideosAba[indiceVideoAba] || null;
              indiceVideoAba++;
              if (videoInfo && videoInfo.traducao_interprete) {
                textoRespostaFormatado = `(Resposta em LIBRAS — Tradução por ${videoInfo.nome_interprete || "Intérprete"}): ${limparFormatacaoParaPDF(videoInfo.traducao_interprete)}`;
              } else {
                textoRespostaFormatado = `${textoLimpo} (Aguardando tradução escrita do Intérprete de LIBRAS no painel)`;
              }
            }

            if (parAtual && parAtual.questao === questaoOficialAtual) {
              parAtual.respostas.push(textoRespostaFormatado);
            } else {
              parAtual = {
                questao: questaoOficialAtual,
                respostas: [textoRespostaFormatado]
              };
              paresQuestaoResposta.push(parAtual);
            }
          }
        });

        paresQuestaoResposta.forEach(par => {
          if (par.questao) {
            doc.fontSize(10).fillColor('#0057b8').text(`Questão Oficial: ${par.questao}`, 50, doc.y, { width: 495 });
          }
          doc.fontSize(10).fillColor('black').text(`Resposta do Aluno: ${par.respostas.join(" | ")}`, 50, doc.y, { width: 495 });
          doc.moveDown(0.5);
        });
        doc.moveDown();

        if (i >= 5) {
          doc.fontSize(10).text('Validação do Professor:', 50, doc.y, { underline: true, width: 495 });
          doc.moveDown(0.5);

          let areaNome = "";
          if (i === 5) areaNome = "LINGUAGENS";
          else if (i === 6) areaNome = "MATEMÁTICA";
          else if (i === 7) areaNome = "CIÊNCIAS DA NATUREZA";
          else if (i === 8) areaNome = "CIÊNCIAS HUMANAS";

          const competencias = extrairCompetenciasEHabilidades(matrizCompleta, areaNome);

          if (competencias.length > 0) {
            competencias.forEach(comp => {
              doc.fontSize(10).text(comp.titulo, 50, doc.y, { underline: true, width: 495 });
              doc.moveDown(0.3);

              comp.habilidades.forEach(hab => {
                if (doc.y > doc.page.height - 80) {
                  doc.addPage();
                }
                const checkboxX = 50;
                const checkboxY = doc.y + 1;

                doc.rect(checkboxX, checkboxY, 9, 9).stroke();
                doc.fontSize(10).text(hab, checkboxX + 16, doc.y, { width: 479 });
                doc.x = 50;
                doc.moveDown(0.4);
              });
              doc.moveDown(0.5);
            });
          } else {
            const matrizNormalizada = matrizCompleta.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const regexArea = new RegExp(`(?:\\[${areaNome}\\]|${areaNome}\\s*\\n)([\\s\\S]*?)(?=\\[|$)`, 'i');
            const match = matrizNormalizada.match(regexArea);

            if (match) {
              const linhas = match[1].split('\n').map(l => l.trim()).filter(l => l.startsWith('H'));
              if (linhas.length > 0) {
                linhas.forEach(hab => {
                  const checkboxX = 50;
                  const checkboxY = doc.y;

                  doc.rect(checkboxX, checkboxY, 10, 10).stroke();
                  doc.fontSize(10).text(`  ${hab}`, checkboxX + 15, checkboxY - 2, { width: 480 });
                  doc.moveDown(0.8);
                });
              } else {
                doc.fontSize(10).text('[ ] Nenhuma habilidade encontrada na matriz para esta área.');
              }
            } else {
              doc.fontSize(10).text('[ ] Nenhuma competência/habilidade encontrada na matriz para esta área.');
            }
          }
          doc.moveDown();
        }
      }
    }

    doc.end();

  } catch (e) { next(e); }
});

// 5. Deletar aluno
router.delete("/alunos/:id", async (req, res, next) => {
  try {
    const { id } = req.params;
    const { data: formularios } = await supabase.from("formularios").select("id").eq("aluno_id", id);
    if (formularios && formularios.length > 0) {
      const idsFormularios = formularios.map(f => f.id);
      await supabase.from("mensagens_chat").delete().in("formulario_id", idsFormularios);
    }
    await supabase.from("formularios").delete().eq("aluno_id", id);
    const { error } = await supabase.from("alunos").delete().eq("id", id);
    if (error) throw error;
    res.json({ ok: true, mensagem: "Aluno e registros deletados com sucesso." });
  } catch (e) { next(e); }
});

export default router;