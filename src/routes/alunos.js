// src/routes/alunos.js
import { Router } from "express";
import { supabase } from "../config/supabase.js";

const router = Router();

// 1. Criar ou buscar aluno (respeitando bloqueio do coordenador)
router.post("/", async (req, res, next) => {
  try {
    const { nome_completo, email, tipo_deficiencia } = req.body;
    let { cpf } = req.body;

    if (!nome_completo || !cpf || !email) {
      return res.status(400).json({ ok: false, mensagem: "Campos obrigatorios: nome_completo, cpf, email" });
    }

    const cpfNumeros = cpf.replace(/\D/g, '');
    cpf = cpfNumeros.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");

    let { data: existente } = await supabase.from("alunos").select("*").eq("cpf", cpf).maybeSingle();
    
    if (!existente) {
      const { data: existenteSemMascara } = await supabase.from("alunos").select("*").eq("cpf", cpfNumeros).maybeSingle();
      existente = existenteSemMascara;
    }

    if (existente) {
      if (existente.acesso_bloqueado) {
        return res.status(403).json({
          ok: false,
          bloqueado: true,
          mensagem: "Seu acesso está bloqueado pelo coordenador. Procure a coordenação pedagógica para liberar."
        });
      }
      return res.json({ ok: true, aluno: existente, existente: true });
    }

    const deficienciaValida = ["Cego", "Surdo"].includes(tipo_deficiencia) ? tipo_deficiencia : "Nenhuma";

    const { data, error } = await supabase
      .from("alunos")
      .insert({
        nome_completo,
        cpf,
        email,
        tipo_deficiencia: deficienciaValida,
        acesso_bloqueado: false
      })
      .select()
      .single();
    if (error) throw error;
    
    res.status(201).json({ ok: true, aluno: data, existente: false });
  } catch (e) { next(e); }
});

// 2. Verifica se o CPF existe, se está bloqueado e recupera o formulário real com progresso
router.post("/verificar", async (req, res, next) => {
  try {
    const { cpf, segmento } = req.body;
    if (!cpf) return res.status(400).json({ ok: false, mensagem: "CPF e obrigatorio" });

    const cpfNumeros = cpf.replace(/\D/g, '');
    const cpfFormatado = cpfNumeros.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");

    let { data: aluno, error: errA } = await supabase.from("alunos").select("*").eq("cpf", cpfFormatado).maybeSingle();
    
    if (!aluno) {
      const { data: alunoSemMascara, error: errB } = await supabase.from("alunos").select("*").eq("cpf", cpfNumeros).maybeSingle();
      if (errB) throw errB;
      aluno = alunoSemMascara;
    }

    if (errA) throw errA;
    if (!aluno) return res.json({ ok: true, existe: false, aluno: null });

    if (aluno.acesso_bloqueado) {
      return res.json({
        ok: true,
        existe: true,
        bloqueado: true,
        aluno: aluno,
        mensagem: "Seu acesso está bloqueado pelo coordenador. Procure a coordenação pedagógica para liberar."
      });
    }

    // Busca todos os formulários do aluno (do mais recente para o mais antigo)
    const { data: todosForms, error: errForms } = await supabase
      .from("formularios")
      .select("*")
      .eq("aluno_id", aluno.id)
      .order("id", { ascending: false });

    if (errForms) throw errForms;

    const listaForms = todosForms || [];
    const ultimoFormulario = listaForms[0] || null;

    // Filtra pelo segmento se informado
    const candidatos = (segmento && segmento !== "PENDENTE")
      ? listaForms.filter(f => f.segmento === segmento)
      : listaForms;

    let formularioComProgresso = null;

    // Prioriza o formulário que já possui mensagens gravadas (evita abrir formulário vazio criado por engano)
    for (const f of candidatos) {
      const { count } = await supabase
        .from("mensagens_chat")
        .select("id", { count: "exact", head: true })
        .eq("formulario_id", f.id);

      if (count && count > 0) {
        formularioComProgresso = f;
        break;
      }
    }

    // Se nenhum tiver mensagens ainda, pega o primeiro candidato disponível
    if (!formularioComProgresso && candidatos.length > 0) {
      formularioComProgresso = candidatos[0];
    }

    res.json({ 
      ok: true, 
      existe: true, 
      bloqueado: false,
      aluno: aluno, 
      formulario_em_andamento: formularioComProgresso,
      ultimo_formulario: formularioComProgresso || ultimoFormulario
    });
  } catch (e) { next(e); }
});

export default router;