/* ============================================================
   Nova EJA - Rotas de IA
   ============================================================ */

/* ============================================================
   Nova EJA - Rotas de IA
   ============================================================ */

import { Router } from "express";
import { analisar, chat, validarFinal } from "../controllers/iaController.js";

const router = Router();

router.post("/analisar", analisar);
router.post("/chat", chat);
router.post("/validar-final", validarFinal);

// Divide textos maiores em blocos de até 180 caracteres respeitando pontuação
function dividirTextoParaTTS(texto, limite = 180) {
  const frases = texto.match(/[^.!?]+[.!?]*\s*/g) || [texto];
  const blocos = [];
  let atual = "";

  for (const frase of frases) {
    if ((atual + frase).length <= limite) {
      atual += frase;
    } else {
      if (atual.trim()) blocos.push(atual.trim());
      if (frase.length <= limite) {
        atual = frase;
      } else {
        const palavras = frase.split(" ");
        atual = "";
        for (const p of palavras) {
          if ((atual + " " + p).trim().length <= limite) {
            atual = (atual + " " + p).trim();
          } else {
            if (atual) blocos.push(atual);
            atual = p;
          }
        }
      }
    }
  }
  if (atual.trim()) blocos.push(atual.trim());
  return blocos;
}

// Síntese de Voz Natural Gratuita (compatível com Render sem bloqueio de IP)
router.post("/tts", async (req, res) => {
  try {
    const { texto } = req.body;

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

    const blocos = dividirTextoParaTTS(textoLimpo, 180);
    const buffers = [];

    for (const bloco of blocos) {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(bloco)}&tl=pt-BR&client=tw-ob`;
      const resp = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
      });

      if (!resp.ok) {
        throw new Error(`Falha HTTP ${resp.status} ao obter áudio`);
      }

      const arrayBuf = await resp.arrayBuffer();
      buffers.push(Buffer.from(arrayBuf));
    }

    const audioFinal = Buffer.concat(buffers);

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(audioFinal);
  } catch (erro) {
    console.error("Erro no serviço TTS:", erro.message);
    res.status(500).json({ ok: false, mensagem: erro.message });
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