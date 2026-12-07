/**
 * Diagnóstico read-only: Uberaba out→nov CMV MP/Bebidas.
 * NÃO grava nada no banco.
 */
import { config } from 'dotenv';
import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';
import XLSX from 'xlsx';

config({ path: '.env.local' });
const prisma = new PrismaClient();

const PATH =
  'c:/Users/User/Downloads/CMV_DESPERDÍCIO - UBERABA 2026.xlsx';
const STORE = 'uberaba';
const COMP_OUT = '2026-10';
const COMP_NOV = '2026-11';

function n(v) {
  if (v == null) return 0;
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}
function round2(x) {
  return Math.round(x * 100) / 100;
}
function money(x) {
  return round2(x).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Parser mínimo alinhado a importar-saldo-parse (B, AE, AG + âncoras de seção). */
function cellStr(ws, r, c) {
  const cell = ws[XLSX.utils.encode_cell({ r, c })];
  if (!cell) return '';
  return String(cell.w ?? cell.v ?? '').trim();
}
function cellNum(ws, r, c) {
  const cell = ws[XLSX.utils.encode_cell({ r, c })];
  if (!cell) return null;
  if (cell.t === 'e') return null;
  const rawW = cell.w != null ? String(cell.w).trim() : '';
  if (/^#(DIV\/0!|N\/A|VALUE!|REF!|NAME\?|NUM!|NULL!)/i.test(rawW)) return null;
  if (typeof cell.v === 'number' && Number.isFinite(cell.v)) return cell.v;
  if (rawW) {
    const x = Number(rawW.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(x) ? x : null;
  }
  if (cell.v != null) {
    const x = Number(cell.v);
    return Number.isFinite(x) ? x : null;
  }
  return null;
}

function detectarSecao(texto) {
  const t = texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  if (/materia[\s-]*prima|mat[eé]ria[\s-]*prima/.test(t)) return 'MATERIA_PRIMA';
  if (/embalagem|embalacoes|embalagens/.test(t)) return 'EMBALAGEM';
  if (/bebida/.test(t)) return 'BEBIDA';
  return null;
}

function parseAba(ws) {
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  let secao = null;
  const linhas = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const b = cellStr(ws, r, 1);
    const sec = detectarSecao(b) || detectarSecao(cellStr(ws, r, 0));
    if (sec) {
      secao = sec;
      continue;
    }
    if (!secao) continue;
    if (!b || /^total/i.test(b)) continue;
    // fim de bloco típico
    if (/^desperd/i.test(b) || /^resumo/i.test(b)) {
      secao = null;
      continue;
    }
    const qtd = cellNum(ws, r, 30); // AE
    const custo = cellNum(ws, r, 32); // AG
    const valorAH = cellNum(ws, r, 33); // AH
    if (qtd == null && custo == null && valorAH == null) continue;
    if ((qtd ?? 0) === 0 && (custo ?? 0) === 0 && (valorAH ?? 0) === 0) continue;
    linhas.push({
      linha: r + 1,
      nome: b,
      secao,
      qtd: qtd ?? 0,
      custo: custo,
      valorAH: valorAH,
      valorCalc: round2((qtd ?? 0) * (custo ?? 0)),
    });
  }
  return linhas;
}

function norm(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function main() {
  // --- Planilha ---
  const wb = XLSX.readFile(PATH);
  const abaNome = wb.SheetNames.find((n) => /outubro/i.test(n.trim()));
  if (!abaNome) throw new Error('aba OUTUBRO não encontrada');
  const planilha = parseAba(wb.Sheets[abaNome]);

  const sumPlan = (sec) =>
    round2(
      planilha
        .filter((l) => l.secao === sec)
        .reduce((a, l) => a + (l.valorAH ?? l.valorCalc), 0),
    );
  const sumPlanCalc = (sec) =>
    round2(
      planilha.filter((l) => l.secao === sec).reduce((a, l) => a + l.valorCalc, 0),
    );

  console.log('=== PLANILHA OUTUBRO ===');
  console.log('aba', JSON.stringify(abaNome));
  for (const sec of ['MATERIA_PRIMA', 'EMBALAGEM', 'BEBIDA']) {
    const itens = planilha.filter((l) => l.secao === sec);
    console.log(
      sec,
      'itens',
      itens.length,
      'soma AH/valor',
      money(sumPlan(sec)),
      'soma qtd*AG',
      money(sumPlanCalc(sec)),
    );
  }

  // AG99 hint
  const ws = wb.Sheets[abaNome];
  console.log('célula AG99', cellNum(ws, 98, 32), 'AH99', cellNum(ws, 98, 33));
  console.log('célula AG98', cellNum(ws, 97, 32), 'AH98', cellNum(ws, 97, 33));

  // --- Banco ---
  const tenants = await prisma.cmvSaldoEstoque.findMany({
    where: { storeSlug: STORE, competencia: COMP_OUT },
    distinct: ['userId'],
    select: { userId: true },
  });
  console.log('\n=== TENANTS com saldo out ===', tenants);

  // Prefer tenant with most rows
  let best = null;
  for (const t of tenants) {
    const c = await prisma.cmvSaldoEstoque.count({
      where: { userId: t.userId, storeSlug: STORE, competencia: COMP_OUT },
    });
    if (!best || c > best.c) best = { userId: t.userId, c };
  }
  if (!best) {
    console.log('SEM SALDO OUTUBRO no banco (.env.local)');
    // try .env
    return;
  }
  const userId = best.userId;
  console.log('usando userId', userId, 'rows', best.c);

  const [saldosOut, configs, saldosNov, lancsNov] = await Promise.all([
    prisma.cmvSaldoEstoque.findMany({
      where: { userId, storeSlug: STORE, competencia: COMP_OUT },
    }),
    prisma.cmvRealInsumoConfig.findMany({
      where: { userId },
      include: { estoqueInsumo: { select: { id: true, nome: true } } },
    }),
    prisma.cmvSaldoEstoque.findMany({
      where: { userId, storeSlug: STORE, competencia: COMP_NOV },
    }),
    prisma.cmvLancamento.findMany({
      where: { userId, storeSlug: STORE, competencia: COMP_NOV },
      select: {
        tipo: true,
        quantidade: true,
        valorTotal: true,
        estoqueInsumoId: true,
      },
    }),
  ]);

  const ids = [...new Set(saldosOut.map((s) => s.estoqueInsumoId))];
  const insumos = await prisma.estoqueInsumo.findMany({
    where: { id: { in: ids } },
    select: { id: true, nome: true },
  });
  const nomeById = new Map(insumos.map((i) => [i.id, i.nome]));

  const cfgById = new Map(configs.map((c) => [c.estoqueInsumoId, c]));
  const cfgAtivos = configs.filter((c) => c.ativo);

  // Soma saldo out bruto e por seção do catálogo
  let totalOut = 0;
  const porSecao = {
    MATERIA_PRIMA: 0,
    EMBALAGEM: 0,
    BEBIDA: 0,
    SEM_CFG: 0,
    INATIVO: 0,
    CUSTO_NULL: 0,
  };
  const detalheOut = [];
  for (const s of saldosOut) {
    const q = n(s.qtdFinal);
    const c = s.custoMedio != null ? n(s.custoMedio) : null;
    const valor = round2(q * (c ?? 0));
    totalOut += valor;
    const cfg = cfgById.get(s.estoqueInsumoId);
    let bucket = 'SEM_CFG';
    if (cfg) bucket = cfg.ativo ? cfg.secao : 'INATIVO';
    if (bucket in porSecao) porSecao[bucket] += valor;
    else porSecao[bucket] = (porSecao[bucket] || 0) + valor;
    if (q > 0 && c == null) porSecao.CUSTO_NULL += q;
    detalheOut.push({
      id: s.estoqueInsumoId,
      nome: nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId,
      qtd: q,
      custo: c,
      valor,
      origem: s.origem,
      custoOrigem: s.custoOrigem,
      custoOrigemDetalhe: s.custoOrigemDetalhe,
      secaoCfg: cfg?.secao ?? null,
      ativo: cfg?.ativo ?? null,
    });
  }

  console.log('\n=== BANCO SALDO OUT ===');
  console.log('linhas', saldosOut.length, 'valor total qtd*custo', money(round2(totalOut)));
  console.log(
    'por seção (cfg ativo)/órfão:',
    Object.fromEntries(
      Object.entries(porSecao).map(([k, v]) => [k, typeof v === 'number' && k !== 'CUSTO_NULL' ? money(round2(v)) : v]),
    ),
  );
  console.log('saldos nov linhas', saldosNov.length);
  console.log(
    'lançamentos nov',
    lancsNov.length,
    'valor por tipo',
    lancsNov.reduce((acc, l) => {
      acc[l.tipo] = round2((acc[l.tipo] || 0) + n(l.valorTotal));
      return acc;
    }, {}),
  );

  // Simula montarFechamento nov (sem gravação): só linhas de cfg ativo
  const iniMap = new Map(saldosOut.map((s) => [s.estoqueInsumoId, s]));
  const fimMap = new Map(saldosNov.map((s) => [s.estoqueInsumoId, s]));
  const lancByIns = new Map();
  for (const l of lancsNov) {
    if (!lancByIns.has(l.estoqueInsumoId)) lancByIns.set(l.estoqueInsumoId, []);
    lancByIns.get(l.estoqueInsumoId).push(l);
  }

  const linhasNov = cfgAtivos.map((cfg) => {
    const ini = iniMap.get(cfg.estoqueInsumoId);
    const fim = fimMap.get(cfg.estoqueInsumoId);
    const itemLancs = lancByIns.get(cfg.estoqueInsumoId) || [];
    let comprasValor = 0;
    let transfEnviadaValor = 0;
    let transfRecebidaValor = 0;
    let desperdicioValor = 0;
    for (const l of itemLancs) {
      const v = n(l.valorTotal);
      if (l.tipo === 'COMPRA_NFE' || l.tipo === 'COMPRA_MANUAL') comprasValor += v;
      else if (l.tipo === 'TRANSFERENCIA_SAIDA') transfEnviadaValor += v;
      else if (l.tipo === 'TRANSFERENCIA_ENTRADA') transfRecebidaValor += v;
      else if (l.tipo === 'DESPERDICIO') desperdicioValor += v;
    }
    const estoqueInicial = n(ini?.qtdFinal);
    const estoqueFinal = n(fim?.qtdFinal);
    const custoMedioInicial = ini?.custoMedio != null ? n(ini.custoMedio) : null;
    const custoMedioFinal = fim?.custoMedio != null ? n(fim.custoMedio) : null;
    const iniValor = estoqueInicial * (custoMedioInicial ?? 0);
    const fimValor = estoqueFinal * (custoMedioFinal ?? 0);
    const consumoValor = round2(
      iniValor + comprasValor + transfRecebidaValor - transfEnviadaValor - desperdicioValor - fimValor,
    );
    return {
      id: cfg.estoqueInsumoId,
      nome: cfg.estoqueInsumo.nome,
      secao: cfg.secao,
      estoqueInicial,
      custoMedioInicial,
      custoOrigemInicial: ini?.custoOrigem ?? null,
      iniValor: round2(iniValor),
      comprasValor: round2(comprasValor),
      transfEnviadaValor: round2(transfEnviadaValor),
      transfRecebidaValor: round2(transfRecebidaValor),
      desperdicioValor: round2(desperdicioValor),
      estoqueFinal,
      fimValor: round2(fimValor),
      consumoValor,
      temSaldoOut: !!ini,
    };
  });

  for (const sec of ['MATERIA_PRIMA', 'EMBALAGEM', 'BEBIDA']) {
    const ls = linhasNov.filter((l) => l.secao === sec);
    const cmv = round2(ls.reduce((a, l) => a + l.consumoValor, 0));
    const ini = round2(ls.reduce((a, l) => a + l.iniValor, 0));
    const compras = round2(ls.reduce((a, l) => a + l.comprasValor, 0));
    console.log(
      `\nNOV card ${sec}: cmv=${money(cmv)} iniValor=${money(ini)} compras(ritmo)=${money(compras)} linhasComIni=${ls.filter((l) => l.estoqueInicial > 0).length}`,
    );
  }

  // --- Match planilha × banco (por nome normalizado) ---
  function matchNome(nomePlan, candidatos) {
    const np = norm(nomePlan);
    let bestM = null;
    for (const c of candidatos) {
      const nc = norm(c.nome);
      if (nc === np) return { item: c, score: 1 };
      if (nc.includes(np) || np.includes(nc)) {
        const score = Math.min(np.length, nc.length) / Math.max(np.length, nc.length);
        if (!bestM || score > bestM.score) bestM = { item: c, score };
      }
    }
    return bestM;
  }

  function diffsParaSecao(secaoPlanilha, secaoCard) {
    const planItens = planilha.filter((l) => l.secao === secaoPlanilha);
    const bancoSecao = detalheOut.filter(
      (d) => d.secaoCfg === secaoCard && d.ativo === true,
    );
    const usados = new Set();
    const rows = [];

    for (const p of planItens) {
      const valorP = round2(p.valorAH ?? p.valorCalc);
      const m = matchNome(
        p.nome,
        detalheOut.filter((d) => !usados.has(d.id)),
      );
      // prefer exact among all, then mark
      const exact = detalheOut.find((d) => !usados.has(d.id) && norm(d.nome) === norm(p.nome));
      const hit = exact || (m && m.score >= 0.7 ? m.item : null);

      if (!hit) {
        if (valorP === 0 && p.qtd === 0) continue;
        rows.push({
          produto: p.nome,
          qtdOut: p.qtd,
          custoOut: p.custo,
          valorOut: valorP,
          qtdNov: 0,
          custoNov: null,
          valorNov: 0,
          diff: round2(0 - valorP),
          motivo: 'sem match / não importado',
          secaoPlan: secaoPlanilha,
          secaoCfg: null,
        });
        continue;
      }
      usados.add(hit.id);
      const cfg = cfgById.get(hit.id);
      const noCard = !cfg || !cfg.ativo || cfg.secao !== secaoCard;
      const valorNov = noCard ? 0 : round2(hit.qtd * (hit.custo ?? 0));
      // Only list if planilha vs o que entra no card diverge
      const diff = round2(valorNov - valorP);
      let motivo = 'ok';
      if (!cfg) motivo = 'fora do catálogo CMV';
      else if (!cfg.ativo) motivo = 'item inativo no catálogo';
      else if (cfg.secao !== secaoCard) motivo = `categoria diferente (cfg=${cfg.secao})`;
      else if (hit.custo == null && hit.qtd > 0) motivo = 'custo pendente';
      else if (
        p.custo != null &&
        hit.custo != null &&
        Math.abs(hit.custo - p.custo) > 0.0005
      )
        motivo = `custo diferente (plan ${p.custo} vs saldo ${hit.custo}, origem ${hit.custoOrigem})`;
      else if (Math.abs(hit.qtd - p.qtd) > 0.0005)
        motivo = `qtd diferente (plan ${p.qtd} vs saldo ${hit.qtd})`;
      else if (Math.abs(diff) > 0.009) motivo = 'arredondamento/outro';

      if (Math.abs(diff) > 0.009 || motivo !== 'ok') {
        rows.push({
          produto: hit.nome,
          produtoPlan: p.nome,
          qtdOut: hit.qtd,
          custoOut: hit.custo,
          valorOut: round2(hit.qtd * (hit.custo ?? 0)),
          valorPlan: valorP,
          qtdPlan: p.qtd,
          custoPlan: p.custo,
          qtdNov: noCard ? 0 : hit.qtd,
          custoNov: noCard ? null : hit.custo,
          valorNov,
          diff: round2(valorNov - valorP),
          motivo,
          secaoPlan: secaoPlanilha,
          secaoCfg: cfg?.secao ?? null,
          custoOrigem: hit.custoOrigem,
        });
      }
    }

    // Itens no card/banco da seção que não estão na planilha dessa seção
    for (const d of bancoSecao) {
      if (usados.has(d.id)) continue;
      if (d.qtd <= 0) continue;
      const valor = round2(d.qtd * (d.custo ?? 0));
      rows.push({
        produto: d.nome,
        qtdOut: d.qtd,
        custoOut: d.custo,
        valorOut: valor,
        valorPlan: 0,
        qtdNov: d.qtd,
        custoNov: d.custo,
        valorNov: valor,
        diff: valor,
        motivo: 'no banco/card, ausente na planilha desta seção',
        secaoPlan: secaoPlanilha,
        secaoCfg: d.secaoCfg,
        custoOrigem: d.custoOrigem,
      });
    }

    return rows;
  }

  // Também: órfãos com saldo (não entram no card)
  const orfaos = detalheOut.filter(
    (d) => d.qtd > 0 && (d.ativo !== true || !d.secaoCfg),
  );

  console.log('\n=== ÓRFÃOS / INATIVOS com qtd>0 ===');
  for (const o of orfaos) {
    console.log(
      JSON.stringify({
        nome: o.nome,
        qtd: o.qtd,
        custo: o.custo,
        valor: o.valor,
        ativo: o.ativo,
        secao: o.secaoCfg,
      }),
    );
  }

  for (const [sec, label] of [
    ['MATERIA_PRIMA', 'MP'],
    ['BEBIDA', 'BEB'],
  ]) {
    const diffs = diffsParaSecao(sec, sec);
    const somaDiff = round2(diffs.reduce((a, r) => a + r.diff, 0));
    console.log(`\n=== DIFFS ${label} (valorNov - valorPlan) soma=${money(somaDiff)} n=${diffs.length} ===`);
    for (const r of diffs.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))) {
      console.log(JSON.stringify(r));
    }
  }

  // Check .env production DB if local totals wrong
  console.log('\n=== CHECK totais esperados ===');
  console.log(
    'MP plan',
    money(sumPlan('MATERIA_PRIMA')),
    'MP card esperado ~31711.89; banco cfg MP',
    money(round2(porSecao.MATERIA_PRIMA)),
  );
  console.log(
    'BEB plan',
    money(sumPlan('BEBIDA')),
    'BEB card esperado ~8681.84; banco cfg BEB',
    money(round2(porSecao.BEBIDA)),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
