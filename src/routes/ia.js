/* ============================================================
   Nova EJA - Rotas de IA
   ============================================================ */

import { Router } from "express";
import { EdgeTTS } from "edge-tts-universal";
import { analisar, chat, validarFinal } from "../controllers/iaController.js";

const router = Router();

router.post("/analisar", analisar);
router.post("/chat", chat);
router.post("/validar-final", validarFinal);

// Síntese de Voz Neural Gratuita (Microsoft Edge TTS)
router.post("/tts", async (req, res) => {
  try {
    const { texto, voz } = req.body;

    if (!texto || !texto.trim()) {
      return res.status(400).json({ ok: false, mensagem: "Texto vazio." });
    }

    const textoLimpo = texto
      .replace(/\[MATRIZ:.*?\]|\[FIM_FORMULARIO\]|\[FIM_BLOCO\]/g, "")
      .replace(/[*#_`~>]/g, "")
      .replace(/([\u{1F300}-\u{1FAFF}])/gu, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!textoLimpo) {
      return res.status(400).json({ ok: false, mensagem: "Nada para sintetizar." });
    }

    const vozEscolhida = voz || "pt-BR-FranciscaNeural";
    const tts = new EdgeTTS(textoLimpo, vozEscolhida);
    const result = await tts.synthesize();
    const audioBuffer = Buffer.from(await result.audio.arrayBuffer());

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(audioBuffer);
  } catch (erro) {
    console.error("Erro no serviço TTS Neural:", erro.message);
    res.status(500).json({ ok: false, mensagem: "Falha ao sintetizar áudio neural." });
  }
});

// Healthcheck simples da IA
router.get("/", (req, res) => {
  res.json({
    ok: true,
    mensagem: "Rota de IA ativa",
    endpoints: ["/analisar", "/chat", "/validar-final", "/tts"]
  });
});

export default router;