/**
 * Read-only: audita custo médio CMV Real — Uberaba.
 * Foco: abacaxi + todos os itens com divergência planilha/NF vs sistema.
 *
 * npx tsx --env-file=.env.prod-backup scripts/diag-uberaba-custo-medio.ts
 * npx tsx --env-file=.env.prod-backup scripts/diag-uberaba-custo-medio.ts --comp=2026-11
 */
import { config } from 'dotenv';
config({ path: '.env.local' });
config({ path: '.env' });

import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { parseSaldoDaAba } from '../src/lib/nfe/importar-saldo-parse';
import { matchNomeProdutoLista } from '../src/lib/nfe/match-nome-produto';
import { normalizarDescricao } from '../src/lib/nfe/normalize';
import { quantidadeEValorDeCompra } from '../src/lib/nfe/bonificacao';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx') as typeof import('xlsx');

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const STORE = 'uberaba';
const argComp = process.argv.find((a) => a.startsWith('--comp='));
const COMP = argComp?.split('=')[1] || '2026-11';
const COMP_ANT = (() => {
  const [y, m] = COMP.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1, 1));
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
})();

const prisma = new PrismaClient();

function n(v: unknown): number {
  if (v == null) return 0;
  return typeof v === 'number' ? v : Number(v);
}
function round2(v: number) {
  return Math.round(v * 100) / 100;
}
function round4(v: number) {
  return Math.round(v * 10000) / 10000;
}
function fmt(v: number) {
  const neg = v < 0;
  const s = Math.abs(v).toFixed(4).replace('.', ',');
  const [i, d] = s.split(',');
  return `${neg ? '-' : ''}R$ ${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}`;
}
function fmt2(v: number) {
  const neg = v < 0;
  const s = Math.abs(v).toFixed(2).replace('.', ',');
  const [i, d] = s.split(',');
  return `${neg ? '-' : ''}R$ ${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}`;
}

function findUberabaWorkbook(): string | null {
  const dirs = ['D:/mods/mds sa/mods the sims', 'D:/mods/mds sa', process.cwd()];
  const hits: Array<{ full: string; mtime: number }> = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.xlsx')) continue;
      const up = f.toUpperCase();
      if (!up.includes('UBERABA')) continue;
      if (up.startsWith('CMV-')) continue;
      hits.push({
        full: path.join(dir, f),
        mtime: fs.statSync(path.join(dir, f)).mtimeMs,
      });
    }
  }
  // também procurar em docs/
  const docs = path.join(process.cwd(), 'docs');
  if (fs.existsSync(docs)) {
    for (const f of fs.readdirSync(docs)) {
      if (!f.toLowerCase().endsWith('.xlsx')) continue;
      if (!f.toUpperCase().includes('UBERABA')) continue;
      hits.push({
        full: path.join(docs, f),
        mtime: fs.statSync(path.join(docs, f)).mtimeMs,
      });
    }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits[0]!.full;
}

async function main() {
  const host = (process.env.DATABASE_URL || '').match(/@([^/?]+)/)?.[1] ?? '?';
  console.log(`host=${host}`);
  console.log(`loja=${STORE} competência=${COMP} (ini=${COMP_ANT})\n`);

  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER, ativo: true },
    include: {
      estoqueInsumo: { select: { id: true, nome: true, unidade: true, insumoId: true } },
    },
    orderBy: [{ secao: 'asc' }, { ordem: 'asc' }],
  });

  const ids = configs.map((c) => c.estoqueInsumoId);
  const nomeById = new Map(configs.map((c) => [c.estoqueInsumoId, c.estoqueInsumo.nome]));
  const secaoById = new Map(configs.map((c) => [c.estoqueInsumoId, c.secao]));

  const [saldosIni, saldosFim, lancs] = await Promise.all([
    prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP_ANT, estoqueInsumoId: { in: ids } },
    }),
    prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP, estoqueInsumoId: { in: ids } },
    }),
    prisma.cmvLancamento.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP, estoqueInsumoId: { in: ids } },
      include: {
        nfeItem: {
          select: {
            id: true,
            descricao: true,
            cfop: true,
            quantidade: true,
            quantidadeConvertida: true,
            valorLiquido: true,
            valorBruto: true,
            custoUnitario: true,
            fatorConversao: true,
            nota: { select: { numero: true, dataEntrada: true, status: true } },
          },
        },
      },
      orderBy: { data: 'asc' },
    }),
  ]);

  const iniBy = new Map(saldosIni.map((s) => [s.estoqueInsumoId, s]));
  const fimBy = new Map(saldosFim.map((s) => [s.estoqueInsumoId, s]));
  const lancBy = new Map<string, typeof lancs>();
  for (const l of lancs) {
    const arr = lancBy.get(l.estoqueInsumoId) ?? [];
    arr.push(l);
    lancBy.set(l.estoqueInsumoId, arr);
  }

  // Planilha (se existir)
  const wbPath = findUberabaWorkbook();
  const planById = new Map<string, { nome: string; qtd: number; custo: number; valor: number }>();
  if (wbPath) {
    console.log(`Planilha: ${wbPath}`);
    try {
      const wb = XLSX.readFile(wbPath, { cellDates: true });
      // tentar aba OUTUBRO / NOVEMBRO / etc
      const monthNames: Record<string, string[]> = {
        '01': ['JANEIRO', 'JAN'],
        '02': ['FEVEREIRO', 'FEV'],
        '03': ['MARCO', 'MARÇO', 'MAR'],
        '04': ['ABRIL', 'ABR'],
        '05': ['MAIO', 'MAI'],
        '06': ['JUNHO', 'JUN'],
        '07': ['JULHO', 'JUL'],
        '08': ['AGOSTO', 'AGO'],
        '09': ['SETEMBRO', 'SET'],
        '10': ['OUTUBRO', 'OUT'],
        '11': ['NOVEMBRO', 'NOV'],
        '12': ['DEZEMBRO', 'DEZ'],
      };
      const mm = COMP.slice(5);
      const aliases = monthNames[mm] ?? [];
      const sheetName =
        wb.SheetNames.find((s) => aliases.some((a) => s.toUpperCase().includes(a))) ||
        wb.SheetNames.find((s) => /OUT|NOV|SALDO|CMV/i.test(s)) ||
        wb.SheetNames[0];
      console.log(`  aba usada: ${sheetName} (sheets: ${wb.SheetNames.join(', ')})`);
      const parsed = parseSaldoDaAba(wb.Sheets[sheetName!]);
      const catalogo = configs.map((c) => ({
        id: c.estoqueInsumoId,
        nome: c.estoqueInsumo.nome,
        nomeNormalizado: normalizarDescricao(c.estoqueInsumo.nome),
        secao: c.secao,
      }));
      for (const row of parsed) {
        const m = matchNomeProdutoLista(row.nome, catalogo);
        if (m.status === 'nao_encontrado' || !m.item) continue;
        const custo = n(row.custoPlanilha ?? row.custoMedio ?? row.custoInicial);
        planById.set(m.item.id, {
          nome: row.nome,
          qtd: n(row.qtdFinal),
          custo,
          valor: n(row.valorFinal),
        });
      }
      console.log(`  linhas planilha casadas: ${planById.size}\n`);
    } catch (e) {
      console.log(`  erro lendo planilha: ${(e as Error).message}\n`);
    }
  } else {
    console.log('Planilha Uberaba não encontrada localmente — auditoria só com banco/NFs.\n');
  }

  type Row = {
    id: string;
    nome: string;
    secao: string;
    iniQtd: number;
    iniCusto: number | null;
    iniOrigem: string | null;
    comprasQtd: number;
    comprasValor: number;
    comprasUnit: number | null;
    trfEntQtd: number;
    trfEntValor: number;
    trfSaiQtd: number;
    trfSaiValor: number;
    despQtd: number;
    despValor: number;
    fimQtd: number;
    fimCusto: number | null;
    fimOrigem: string | null;
    custoMedioCalc: number | null;
    planCusto: number | null;
    planQtd: number | null;
    diffVsPlan: number | null;
    diffVsCompras: number | null;
    nCompras: number;
  };

  const rows: Row[] = [];
  const focoNomes = ['ABACAXI'];

  for (const cfg of configs) {
    const id = cfg.estoqueInsumoId;
    const ini = iniBy.get(id);
    const fim = fimBy.get(id);
    const ls = lancBy.get(id) ?? [];

    let comprasQtd = 0;
    let comprasValor = 0;
    let trfEntQtd = 0;
    let trfEntValor = 0;
    let trfSaiQtd = 0;
    let trfSaiValor = 0;
    let despQtd = 0;
    let despValor = 0;
    let nCompras = 0;

    for (const l of ls) {
      const q = n(l.quantidade);
      const v = n(l.valorTotal);
      if (l.tipo === 'COMPRA_NFE' || l.tipo === 'COMPRA_MANUAL') {
        const compra = quantidadeEValorDeCompra({
          quantidade: q,
          valor: v,
          cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
        });
        comprasQtd += compra.quantidade;
        comprasValor += compra.valor;
        nCompras++;
      } else if (l.tipo === 'TRANSFERENCIA_ENTRADA') {
        trfEntQtd += q;
        trfEntValor += v;
      } else if (l.tipo === 'TRANSFERENCIA_SAIDA') {
        trfSaiQtd += q;
        trfSaiValor += v;
      } else if (l.tipo === 'DESPERDICIO') {
        despQtd += q;
        despValor += v;
      }
    }

    const iniQtd = n(ini?.qtdFinal);
    const iniCusto = ini?.custoMedio != null ? n(ini.custoMedio) : null;
    const fimQtd = n(fim?.qtdFinal);
    const fimCusto = fim?.custoMedio != null ? n(fim.custoMedio) : null;

    const entradasQtd = iniQtd + comprasQtd + trfEntQtd;
    const entradasValor = iniQtd * (iniCusto ?? 0) + comprasValor + trfEntValor;
    const custoMedioCalc = entradasQtd > 0 ? entradasValor / entradasQtd : fimCusto ?? iniCusto;

    const plan = planById.get(id);
    const planCusto = plan && plan.custo > 0 ? plan.custo : null;
    const comprasUnit = comprasQtd > 0 ? comprasValor / comprasQtd : null;

    const diffVsPlan =
      planCusto != null && custoMedioCalc != null ? custoMedioCalc - planCusto : null;
    const diffVsCompras =
      comprasUnit != null && custoMedioCalc != null ? custoMedioCalc - comprasUnit : null;

    rows.push({
      id,
      nome: cfg.estoqueInsumo.nome,
      secao: cfg.secao,
      iniQtd,
      iniCusto,
      iniOrigem: ini?.custoOrigem ?? null,
      comprasQtd,
      comprasValor,
      comprasUnit,
      trfEntQtd,
      trfEntValor,
      trfSaiQtd,
      trfSaiValor,
      despQtd,
      despValor,
      fimQtd,
      fimCusto,
      fimOrigem: fim?.custoOrigem ?? null,
      custoMedioCalc: custoMedioCalc != null ? round4(custoMedioCalc) : null,
      planCusto: planCusto != null ? round4(planCusto) : null,
      planQtd: plan ? plan.qtd : null,
      diffVsPlan: diffVsPlan != null ? round4(diffVsPlan) : null,
      diffVsCompras: diffVsCompras != null ? round4(diffVsCompras) : null,
      nCompras,
    });
  }

  // ── Foco ABACAXI ──────────────────────────────────────────────
  console.log('═'.repeat(78));
  console.log(' DETALHE — ABACAXI');
  console.log('═'.repeat(78));

  for (const cfg of configs.filter((c) => /abacaxi/i.test(c.estoqueInsumo.nome))) {
    const id = cfg.estoqueInsumoId;
    const r = rows.find((x) => x.id === id)!;
    const ls = lancBy.get(id) ?? [];
    const ini = iniBy.get(id);
    const fim = fimBy.get(id);
    const plan = planById.get(id);

    console.log(`\nProduto: ${r.nome} (${cfg.estoqueInsumo.insumoId}) id=...${id.slice(-8)}`);
    console.log(`Seção: ${r.secao}`);
    console.log('\n— Estoque inicial (saldo mês anterior) —');
    if (ini) {
      console.log(
        `  qtd=${n(ini.qtdFinal)} custo=${ini.custoMedio != null ? fmt(n(ini.custoMedio)) : 'null'} origem=${ini.custoOrigem} det=${ini.custoOrigemDetalhe ?? '-'}`,
      );
      console.log(`  valor ini = ${fmt2(n(ini.qtdFinal) * n(ini.custoMedio))}`);
    } else {
      console.log('  (sem saldo inicial)');
    }

    console.log('\n— Compras / movimentações do mês —');
    if (ls.length === 0) console.log('  (nenhum lançamento)');
    for (const l of ls) {
      const q = n(l.quantidade);
      const v = n(l.valorTotal);
      const unit = q > 0 ? v / q : null;
      const nf = l.nfeItem;
      const linha =
        `  ${l.tipo.padEnd(22)} qtd=${q.toFixed(4).padStart(10)} valor=${fmt2(v).padStart(12)}` +
        (unit != null ? ` unit=${fmt(unit)}` : '');
      console.log(linha);
      if (nf) {
        const qNf = n(nf.quantidadeConvertida ?? nf.quantidade);
        const vNf = n(nf.valorLiquido ?? nf.valorBruto);
        const unitNf = qNf > 0 ? vNf / qNf : null;
        const unitItem = nf.custoUnitario != null ? n(nf.custoUnitario) : null;
        console.log(
          `    NF ${nf.nota.numero} [${nf.nota.status}] ${String(nf.nota.dataEntrada).slice(0, 10)}` +
            ` desc="${nf.descricao.slice(0, 50)}" cfop=${nf.cfop ?? '-'} fator=${nf.fatorConversao ?? '-'}`,
        );
        console.log(
          `    NF qtdConv=${qNf} valorLiq=${fmt2(vNf)} unitNF=${unitNf != null ? fmt(unitNf) : '-'} custoUnitItem=${unitItem != null ? fmt(unitItem) : '-'}`,
        );
        if (Math.abs(q - qNf) > 0.0001 || Math.abs(v - vNf) > 0.02) {
          console.log(
            `    ⚠ divergência lançamento×NF: Δqtd=${(q - qNf).toFixed(4)} Δvalor=${fmt2(v - vNf)}`,
          );
        }
      }
    }

    console.log('\n— Estoque final —');
    if (fim) {
      console.log(
        `  qtd=${n(fim.qtdFinal)} custo=${fim.custoMedio != null ? fmt(n(fim.custoMedio)) : 'null'} origem=${fim.custoOrigem} det=${fim.custoOrigemDetalhe ?? '-'}`,
      );
    } else {
      console.log('  (sem saldo final)');
    }

    console.log('\n— Conta do custo médio (fórmula do fechamento) —');
    console.log(`  entradasQtd   = ini(${r.iniQtd}) + compras(${r.comprasQtd}) + trfEnt(${r.trfEntQtd}) = ${r.iniQtd + r.comprasQtd + r.trfEntQtd}`);
    console.log(
      `  entradasValor = ini*custo(${fmt2(r.iniQtd * (r.iniCusto ?? 0))}) + compras(${fmt2(r.comprasValor)}) + trfEnt(${fmt2(r.trfEntValor)}) = ${fmt2(r.iniQtd * (r.iniCusto ?? 0) + r.comprasValor + r.trfEntValor)}`,
    );
    console.log(`  custoMedioCalc = ${r.custoMedioCalc != null ? fmt(r.custoMedioCalc) : 'null'}`);
    console.log(`  unit só compras = ${r.comprasUnit != null ? fmt(r.comprasUnit) : 'n/a'}`);
    console.log(`  custo final gravado = ${r.fimCusto != null ? fmt(r.fimCusto) : 'null'} (${r.fimOrigem})`);
    console.log(`  custo inicial gravado = ${r.iniCusto != null ? fmt(r.iniCusto) : 'null'} (${r.iniOrigem})`);
    if (plan) {
      console.log(`\n— Planilha —`);
      console.log(`  nome="${plan.nome}" qtd=${plan.qtd} custoAG=${fmt(plan.custo)} valorAH=${fmt2(plan.valor)}`);
      console.log(`  Δ calc−planilha = ${r.diffVsPlan != null ? fmt(r.diffVsPlan) : '-'}`);
    }

    // Hipóteses
    console.log('\n— Hipóteses de erro —');
    if (r.iniCusto != null && r.comprasUnit != null && Math.abs(r.iniCusto - r.comprasUnit) > 0.5) {
      console.log(
        `  • Custo inicial (${fmt(r.iniCusto)}) bem diferente do unitário das compras (${fmt(r.comprasUnit)}) → média ponderada puxada pelo estoque inicial.`,
      );
    }
    if (r.fimCusto != null && r.custoMedioCalc != null && Math.abs(r.fimCusto - r.custoMedioCalc) > 0.05) {
      console.log(
        `  • Custo FINAL gravado (${fmt(r.fimCusto)}) ≠ média calculada do mês (${fmt(r.custoMedioCalc)}) — origem=${r.fimOrigem}.`,
      );
    }
    if (r.iniCusto != null && r.fimCusto != null && Math.abs(r.iniCusto - r.fimCusto) < 0.0001 && r.nCompras > 0) {
      console.log(
        `  • Custo final == custo inicial apesar de ${r.nCompras} compra(s): possível cópia do custo da planilha/saldo sem recalcular com as NFs.`,
      );
    }
    if (plan && r.iniCusto != null && Math.abs(plan.custo - r.iniCusto) > 0.05) {
      console.log(
        `  • Custo inicial no banco (${fmt(r.iniCusto)}) ≠ AG planilha (${fmt(plan.custo)}).`,
      );
    }
  }

  // ── Ranking de divergências ───────────────────────────────────
  console.log('\n' + '═'.repeat(78));
  console.log(` DIVERGÊNCIAS — itens com movimento ou saldo (${COMP})`);
  console.log('═'.repeat(78));

  const ativos = rows.filter(
    (r) =>
      r.iniQtd > 0 ||
      r.fimQtd > 0 ||
      r.comprasQtd > 0 ||
      r.trfEntQtd > 0 ||
      r.trfSaiQtd > 0 ||
      r.despQtd > 0,
  );

  // 1) custo final vs média calculada
  const vsCalc = ativos
    .filter((r) => r.fimCusto != null && r.custoMedioCalc != null)
    .map((r) => ({ ...r, d: Math.abs((r.fimCusto ?? 0) - (r.custoMedioCalc ?? 0)) }))
    .filter((r) => r.d >= 0.05)
    .sort((a, b) => b.d - a.d);

  console.log(`\n1) |custoFinal − custoMedioCalc| ≥ R$ 0,05  → ${vsCalc.length} itens`);
  console.log(
    'nome'.padEnd(28) +
      'iniCusto'.padStart(10) +
      'compraU'.padStart(10) +
      'média'.padStart(10) +
      'fimCusto'.padStart(10) +
      'Δ'.padStart(10) +
      '  origemFim',
  );
  for (const r of vsCalc.slice(0, 40)) {
    console.log(
      r.nome.slice(0, 28).padEnd(28) +
        (r.iniCusto != null ? r.iniCusto.toFixed(4) : '-').padStart(10) +
        (r.comprasUnit != null ? r.comprasUnit.toFixed(4) : '-').padStart(10) +
        (r.custoMedioCalc != null ? r.custoMedioCalc.toFixed(4) : '-').padStart(10) +
        (r.fimCusto != null ? r.fimCusto.toFixed(4) : '-').padStart(10) +
        r.d.toFixed(4).padStart(10) +
        `  ${r.fimOrigem ?? '-'}`,
    );
  }

  // 2) vs planilha
  const vsPlan = ativos
    .filter((r) => r.planCusto != null && r.custoMedioCalc != null)
    .map((r) => ({ ...r, d: Math.abs((r.custoMedioCalc ?? 0) - (r.planCusto ?? 0)) }))
    .filter((r) => r.d >= 0.05)
    .sort((a, b) => b.d - a.d);

  console.log(`\n2) |médiaCalc − planilhaAG| ≥ R$ 0,05  → ${vsPlan.length} itens`);
  for (const r of vsPlan.slice(0, 40)) {
    console.log(
      `${r.nome.slice(0, 28).padEnd(28)} plan=${(r.planCusto ?? 0).toFixed(4).padStart(9)} média=${(r.custoMedioCalc ?? 0).toFixed(4).padStart(9)} Δ=${r.d.toFixed(4).padStart(8)} fim=${r.fimCusto?.toFixed(4) ?? '-'} (${r.fimOrigem})`,
    );
  }

  // 3) itens cujo custo final parece “preso” no inicial com compras diferentes
  const stuck = ativos.filter(
    (r) =>
      r.nCompras > 0 &&
      r.iniCusto != null &&
      r.fimCusto != null &&
      r.comprasUnit != null &&
      Math.abs(r.iniCusto - r.fimCusto) < 0.01 &&
      Math.abs(r.comprasUnit - r.fimCusto) >= 0.5,
  );
  console.log(
    `\n3) Custo final ≈ inicial, mas unitário das compras difere ≥ R$ 0,50  → ${stuck.length} itens`,
  );
  for (const r of stuck.slice(0, 40)) {
    console.log(
      `${r.nome.slice(0, 28).padEnd(28)} ini=${r.iniCusto!.toFixed(4)} compraU=${r.comprasUnit!.toFixed(4)} fim=${r.fimCusto!.toFixed(4)} nNF=${r.nCompras} médiaDeveria=${r.custoMedioCalc?.toFixed(4)}`,
    );
  }

  // 4) Resumo por seção do CMV value-flow
  console.log('\n' + '═'.repeat(78));
  console.log(' CMV por seção (value-flow do fechamento)');
  console.log('═'.repeat(78));
  const bySec: Record<string, number> = {};
  for (const r of ativos) {
    const iniV = r.iniQtd * (r.iniCusto ?? r.custoMedioCalc ?? 0);
    const fimV = r.fimQtd * (r.fimCusto ?? r.custoMedioCalc ?? 0);
    const despV = r.despValor > 0 || r.despQtd === 0 ? r.despValor : r.despQtd * (r.custoMedioCalc ?? 0);
    const cmv = round2(iniV + r.comprasValor + r.trfEntValor - r.trfSaiValor - despV - fimV);
    bySec[r.secao] = (bySec[r.secao] ?? 0) + cmv;
  }
  for (const [s, v] of Object.entries(bySec).sort()) {
    console.log(`  ${s.padEnd(16)} ${fmt2(v)}`);
  }

  // Export JSON resumido do abacaxi + top diffs
  const abacaxi = rows.filter((r) => /abacaxi/i.test(r.nome));
  const out = {
    competencia: COMP,
    store: STORE,
    abacaxi,
    topDiffFinalVsCalc: vsCalc.slice(0, 25).map((r) => ({
      nome: r.nome,
      iniCusto: r.iniCusto,
      comprasUnit: r.comprasUnit,
      media: r.custoMedioCalc,
      fimCusto: r.fimCusto,
      delta: r.d,
      origemFim: r.fimOrigem,
      iniQtd: r.iniQtd,
      comprasQtd: r.comprasQtd,
      comprasValor: round2(r.comprasValor),
    })),
    stuck: stuck.map((r) => ({
      nome: r.nome,
      iniCusto: r.iniCusto,
      comprasUnit: r.comprasUnit,
      fimCusto: r.fimCusto,
      mediaDeveria: r.custoMedioCalc,
      nCompras: r.nCompras,
    })),
  };
  const outPath = path.join(process.cwd(), 'scripts', `diag-uberaba-custo-${COMP}.json`);
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf8');
  console.log(`\nJSON: ${outPath}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
