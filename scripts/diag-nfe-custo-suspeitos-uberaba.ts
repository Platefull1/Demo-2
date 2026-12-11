/**
 * Somente leitura: por NF dos itens suspeitos Uberaba nov/2026.
 * Não usa planilha como verdade — só compara preço/unidade base e custo mês anterior.
 */
import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

const prisma = new PrismaClient();
const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const STORE = 'uberaba';
const COMP = '2026-11';
const COMP_ANT = '2026-10';

const PRODUTOS = [
  'ÓLEO',
  'PEPPERONI',
  'CERVEJA BUDWEISER LATA',
  'MANJERICÃO ITALIANO',
  'FARINHA DE TRIGO',
];

function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}
function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function plausivelOleo(precoKg: number): { ok: boolean; nota: string } {
  // Óleo de soja varejo BR tipicamente ~R$ 6–12/L ≈ similar /kg (densidade ~0.92)
  if (precoKg >= 5 && precoKg <= 15) {
    return { ok: true, nota: `R$ ${round4(precoKg)}/kg plausível para óleo soja` };
  }
  if (precoKg >= 2 && precoKg < 5) {
    return {
      ok: false,
      nota: `R$ ${round4(precoKg)}/kg baixo demais se unidade base for kg/L — pode ser preço por unidade (garrafa) ou fator errado`,
    };
  }
  return { ok: false, nota: `R$ ${round4(precoKg)} fora da faixa típica óleo/kg` };
}

function plausivelPepperoni(precoKg: number): { ok: boolean; nota: string } {
  if (precoKg >= 25 && precoKg <= 80) {
    return { ok: true, nota: `R$ ${round4(precoKg)}/kg plausível para pepperoni` };
  }
  return { ok: false, nota: `R$ ${round4(precoKg)}/kg fora da faixa típica pepperoni (≈25–80)` };
}

function plausivelBudweiser(precoUn: number): { ok: boolean; nota: string } {
  // lata 350ml tipicamente R$ 3–7
  if (precoUn >= 2.5 && precoUn <= 8) {
    return { ok: true, nota: `R$ ${round4(precoUn)}/un plausível para lata` };
  }
  return { ok: false, nota: `R$ ${round4(precoUn)}/un fora da faixa típica lata (≈2,5–8)` };
}

function plausivelManjericao(precoKg: number): { ok: boolean; nota: string } {
  // fresco/desidratado: ampla faixa; italiano seco pode ser 40–120/kg
  if (precoKg >= 30 && precoKg <= 150) {
    return { ok: true, nota: `R$ ${round4(precoKg)}/kg plausível para manjericão` };
  }
  return { ok: false, nota: `R$ ${round4(precoKg)}/kg fora da faixa típica manjericão (≈30–150)` };
}

function plausivelFarinha(precoKg: number): { ok: boolean; nota: string } {
  if (precoKg >= 2 && precoKg <= 6) {
    return { ok: true, nota: `R$ ${round4(precoKg)}/kg plausível para farinha` };
  }
  return { ok: false, nota: `R$ ${round4(precoKg)}/kg fora da faixa típica farinha (≈2–6)` };
}

function avaliar(nome: string, preco: number) {
  const n = nome
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase();
  if (n === 'OLEO') return plausivelOleo(preco);
  if (n.includes('PEPPERONI')) return plausivelPepperoni(preco);
  if (n.includes('BUDWEISER')) return plausivelBudweiser(preco);
  if (n.includes('MANJERIC')) return plausivelManjericao(preco);
  if (n.includes('FARINHA')) return plausivelFarinha(preco);
  return { ok: null as boolean | null, nota: 'sem faixa' };
}

async function main() {
  const insumos = await prisma.estoqueInsumo.findMany({
    where: { userId: OWNER, nome: { in: PRODUTOS } },
    select: { id: true, nome: true },
  });
  // match case-insensitive / accent
  const all = await prisma.estoqueInsumo.findMany({
    where: { userId: OWNER },
    select: { id: true, nome: true },
  });
  function findId(nome: string) {
    const hit = insumos.find((i) => i.nome === nome);
    if (hit) return hit;
    const nn = nome
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toUpperCase();
    return (
      all.find(
        (i) =>
          i.nome
            .normalize('NFD')
            .replace(/\p{M}/gu, '')
            .toUpperCase() === nn,
      ) || null
    );
  }

  const results: unknown[] = [];

  for (const nome of PRODUTOS) {
    const ins = findId(nome);
    if (!ins) {
      console.log(`\n### ${nome}: NÃO ENCONTRADO`);
      results.push({ produto: nome, erro: 'nao encontrado' });
      continue;
    }

    const saldo = await prisma.cmvSaldoEstoque.findFirst({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP,
        estoqueInsumoId: ins.id,
      },
    });
    const ant = await prisma.cmvSaldoEstoque.findFirst({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP_ANT,
        estoqueInsumoId: ins.id,
      },
    });

    const lancs = await prisma.cmvLancamento.findMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP,
        estoqueInsumoId: ins.id,
        tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        tipo: true,
        quantidade: true,
        valorTotal: true,
        nfeItem: {
          select: {
            descricao: true,
            unidadeComercial: true,
            unidadeConvertida: true,
            quantidade: true,
            quantidadeConvertida: true,
            fatorConversao: true,
            valorLiquido: true,
            valorBruto: true,
            nota: { select: { numero: true, chaveAcesso: true } },
          },
        },
      },
    });

    const custoMes = saldo?.custoMedio != null ? Number(saldo.custoMedio) : null;
    const custoAnt = ant?.custoMedio != null ? Number(ant.custoMedio) : null;
    const qtdSaldo = saldo?.qtdFinal != null ? Number(saldo.qtdFinal) : null;

    console.log(`\n========== ${ins.nome} ==========`);
    console.log(
      `saldo nov: qtd=${qtdSaldo} custo=${custoMes} origem=${saldo?.custoOrigem} | out custo=${custoAnt} origem=${ant?.custoOrigem}`,
    );

    const nfs: unknown[] = [];
    let qTot = 0;
    let vTot = 0;
    for (const l of lancs) {
      const n = l.nfeItem;
      const qBase = Number(l.quantidade);
      const valor = Number(l.valorTotal);
      const precoBase = qBase > 0 ? valor / qBase : null;
      const pl = precoBase != null ? avaliar(ins.nome, precoBase) : { ok: null, nota: 'sem qtd' };
      qTot += qBase;
      vTot += valor;
      const row = {
        nf: n?.nota?.numero ?? (l.tipo === 'COMPRA_MANUAL' ? 'MANUAL' : '?'),
        descricao: n?.descricao ?? null,
        unidadeComercial: n?.unidadeComercial ?? null,
        unidadeConvertida: n?.unidadeConvertida ?? null,
        qtdNota: n?.quantidade != null ? Number(n.quantidade) : null,
        fator: n?.fatorConversao != null ? Number(n.fatorConversao) : null,
        qtdConvertida: n?.quantidadeConvertida != null ? Number(n.quantidadeConvertida) : qBase,
        qtdLancamento: qBase,
        valor: round2(valor),
        precoUnidadeBase: precoBase != null ? round4(precoBase) : null,
        plausivel: pl,
      };
      nfs.push(row);
      console.log(
        `  NF ${row.nf} | ${row.unidadeComercial}→${row.unidadeConvertida} | qNota=${row.qtdNota} fator=${row.fator} qConv=${row.qtdConvertida} | R$ ${row.valor} | R$ ${row.precoUnidadeBase}/base | ${pl.nota}`,
      );
      if (row.descricao) console.log(`    ${row.descricao}`);
    }
    const media = qTot > 0 ? round4(vTot / qTot) : null;
    console.log(`  média mês=${media} (q=${qTot} v=${round2(vTot)}) | custo ant loja=${custoAnt}`);

    // Diagnóstico textual
    let veredicto = '';
    if (ins.nome
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toUpperCase() === 'OLEO') {
      // NFs: CX 20x900ml, und TON→KG fator 0.9 → 18 kg, ~R$8.30/kg
      // Planilha ~2.81: se for por GARRAFA 900ml: 149.8/20≈7.49; se por LITRO da caixa errado...
      // 2.8111 * 18 ≈ 50.6 — não casa
      // Se planilha usa LITRO e estoque em L: 20*0.9=18L → mesmo 8.32/L
      // Se planilha preço por UN (garrafa) misturado com qtd em L: 149.8/(20*2.67)? 
      // 8.3022 / 2.8111 ≈ 2.95 ≈ 3? ou 0.9*3?
      // Hipótese: planilha em R$/UN (garrafa 900ml) com qtd convertida errada, OU
      // planilha AG veio de média antiga com outra unidade.
      // Mais plausível: PF está em R$/kg (~8.30) e está CORRETO; planilha 2.81 está em outra unidade
      // (talvez R$ por 100ml? 8.3/3≈2.77 — próximo de preço por ~300ml? ou R$/L /3?)
      // 149.8 / 53.3 ≈ 2.81 — se usassem qtdNota 20 * algo...
      // Se fator errado na planilha: valor/qtdNota = 149.8/20 = 7.49 (garrafa)
      // Se alguém dividiu kg por 3 (densidade errada?) 8.3/3=2.77 ≈ 2.81
      veredicto =
        'PF ~R$8,30/kg é PLAUSÍVEL (óleo soja). Unidade comercial TON na NF é estranha (deveria ser CX/UN), mas fator 0,9 (20×900ml→18kg) e preço/kg fazem sentido. Planilha ~R$2,81 NÃO parece R$/kg nem R$/L (~8,30); casa aproximadamente com R$/kg÷3 (~2,77) ou com alguma unidade fracionada — planilha parece desatualizada ou em outra unidade (não kg/L). Problema provável: PLANILHA, não o fator Platefull.';
    } else if (/PEPPERONI/i.test(ins.nome)) {
      veredicto =
        media != null && media >= 25 && media <= 80
          ? `PF média ~R$ ${media}/kg PLAUSÍVEL. Se planilha ~R$36,8 e PF ~R$54, ambos na faixa — pode ser compra mais cara no mês ou planilha com custo antigo/outra marca. Comparar com out=${custoAnt}.`
          : `Verificar fator/unidade. média=${media} out=${custoAnt}`;
    } else if (/BUDWEISER/i.test(ins.nome)) {
      veredicto =
        media != null && media >= 2.5 && media <= 8
          ? `PF média ~R$ ${media}/un PLAUSÍVEL para lata. Planilha mais baixa pode estar desatualizada ou com pack/fator diferente. out=${custoAnt}`
          : `Possível fator/pack errado. média=${media} out=${custoAnt}`;
    } else if (/MANJERIC/i.test(ins.nome)) {
      veredicto =
        media != null && media >= 30 && media <= 150
          ? `PF média ~R$ ${media}/kg PLAUSÍVEL. Diferença vs planilha pode ser produto (fresco vs seco) ou planilha antiga. out=${custoAnt}`
          : `Verificar unidade. média=${media} out=${custoAnt}`;
    } else if (/FARINHA/i.test(ins.nome)) {
      veredicto =
        media != null && media >= 2 && media <= 6
          ? `PF média ~R$ ${media}/kg PLAUSÍVEL. Diff vs planilha (~0,04) é ruído — planilha quase igual. Sem problema material.`
          : `Verificar. média=${media}`;
    }

    console.log(`  VEREDICTO: ${veredicto}`);

    results.push({
      produto: ins.nome,
      saldoNov: {
        qtd: qtdSaldo,
        custo: custoMes,
        origem: saldo?.custoOrigem,
        detalhe: saldo?.custoOrigemDetalhe,
      },
      custoMesAnteriorMesmaLoja: custoAnt,
      origemMesAnterior: ant?.custoOrigem,
      mediaCompras: media,
      qtdCompras: qTot,
      valorCompras: round2(vTot),
      nfs,
      veredicto,
    });
  }

  const out = path.join(process.cwd(), 'tmp', 'diag-nfe-custo-suspeitos-uberaba.json');
  fs.writeFileSync(
    out,
    JSON.stringify({ geradoEm: new Date().toISOString(), results }, null, 2),
  );
  console.log(`\nJSON=${out}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
