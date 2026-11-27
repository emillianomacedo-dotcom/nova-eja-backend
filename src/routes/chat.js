// src/routes/chat.js
import { Router } from "express";
import { supabase } from "../config/supabase.js";

const router = Router();

async function verificarBloqueioPorFormulario(formularioId) {
  const { data: form } = await supabase
    .from("formularios")
    .select("aluno_id")
    .eq("id", formularioId)
    .maybeSingle();

  if (!form || !form.aluno_id) return false;

  const { data: aluno } = await supabase
    .from("alunos")
    .select("acesso_bloqueado")
    .eq("id", form.aluno_id)
    .maybeSingle();

  return Boolean(aluno && aluno.acesso_bloqueado);
}

// POST /api/chat/salvar - Salva uma mensagem (aluno ou ia)
router.post("/salvar", async (req, res, next) => {
  try {
    const { formulario_id, remetente, texto, habilidade_id, aba } = req.body;
    
    if (!formulario_id || !remetente || !texto) {
      return res.status(400).json({ ok: false, mensagem: "Dados incompletos" });
    }

    if (await verificarBloqueioPorFormulario(formulario_id)) {
      return res.status(403).json({
        ok: false,
        bloqueado: true,
        mensagem: "Seu acesso ao chat foi bloqueado pelo coordenador."
      });
    }

    const { data, error } = await supabase
      .from("mensagens_chat")
      .insert({ formulario_id, remetente, texto, habilidade_id, aba })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ ok: true, mensagem: data });
  } catch (e) { next(e); }
});

// POST /api/chat/video-libras - Salva o vídeo gravado em LIBRAS pelo estudante
router.post("/video-libras", async (req, res, next) => {
  try {
    const { formulario_id, aba, duracao_segundos, video_base64 } = req.body;

    if (!formulario_id || !video_base64) {
      return res.status(400).json({ ok: false, mensagem: "Dados do vídeo em LIBRAS incompletos." });
    }

    if (await verificarBloqueioPorFormulario(formulario_id)) {
      return res.status(403).json({
        ok: false,
        bloqueado: true,
        mensagem: "Seu acesso ao chat foi bloqueado pelo coordenador."
      });
    }

    const payloadVideo = JSON.stringify({
      duracao_segundos: Number(duracao_segundos) || 1,
      data_hora: new Date().toISOString(),
      video: video_base64,
      traducao_interprete: "",
      nome_interprete: "",
      data_traducao: null
    });

    const { data, error } = await supabase
      .from("mensagens_chat")
      .insert({
        formulario_id: formulario_id,
        remetente: "video_libras",
        texto: payloadVideo,
        aba: Number(aba) || 1
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ ok: true, registro_id: data.id });
  } catch (e) { next(e); }
});

// GET /api/chat/:formulario_id - Busca o histórico completo do chat
router.get("/:formulario_id", async (req, res, next) => {
  try {
    if (await verificarBloqueioPorFormulario(req.params.formulario_id)) {
      return res.status(403).json({
        ok: false,
        bloqueado: true,
        mensagem: "Seu acesso ao chat está bloqueado pelo coordenador."
      });
    }

    const { data, error } = await supabase
      .from("mensagens_chat")
      .select("*")
      .eq("formulario_id", req.params.formulario_id)
      .order("id", { ascending: true });

    if (error) throw error;
    res.json({ ok: true, mensagens: data });
  } catch (e) { next(e); }
});

// Salvar snapshot de autenticidade a cada mudança de formulário (autorizado pelo aluno)
router.post("/snapshot", async (req, res, next) => {
  try {
    const { formulario_id, aba, motivo, imagem_base64 } = req.body;
    if (!formulario_id || !imagem_base64) {
      return res.status(400).json({ ok: false, mensagem: "Dados incompletos" });
    }

    const { error } = await supabase.from("mensagens_chat").insert({
      formulario_id: formulario_id,
      remetente: "auditoria_camera",
      texto: JSON.stringify({
        motivo: motivo || "mudanca_formulario",
        data_hora: new Date().toISOString(),
        imagem: imagem_base64
      }),
      aba: aba || 1
    });

    if (error) throw error;
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

export default router;