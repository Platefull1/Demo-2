/**
 * Somente leitura: Platefull (qtd×custoMedio) vs planilha de referência (nov).
 * Lista itens em que Platefull está ACIMA da planilha, ordenados por Δ R$.
 *
 *   npx tsx --env-file=.env scripts/diag-platefull-vs-planilha-nov.ts
 *   npx tsx --env-file=.env scripts/diag-platefull-vs-planilha-nov.ts --store=uberaba
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import { PrismaClient } from '@prisma/client';
import { carregarComprasLojaParaCusto } from '../src/lib/nfe/carregar-compras-custo';
import { compraTemFatorUnidadePendente } from '../src/lib/nfe/resolve-custo-medio';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx') as typeof import('xlsx');

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const COMP = '2026-11';
const COMP_ANT = '2026-10';

const STORE_FILES: Record<string, { names: string[]; downloadsDirs: string[] }> = {
  uberaba: {
    names: ['UBERABA'],
    downloadsDirs: [
      path.join(process.env.USERPROFILE || '', 'Downloads'),
      'D:/mods/mds sa/mods the sims',
      'D:/mods/mds sa',
    ],
  },
  ahu: {
    names: ['AHU'],
    downloadsDirs: [
      path.join(process.env.USERPROFILE || '', 'Downloads'),
      'D:/mods/mds sa/mods the sims',
      'D:/mods/mds sa',
    ],
  },
  pilarzinho: {
    names: ['PILARZINHO'],
    downloadsDirs: [
      path.join(process.env.USERPROFILE || '', 'Downloads'),
      'D:/mods/mds sa/mods the sims',
      'D:/mods/mds sa',
    ],
  },
  portao: {
    names: ['PORTAO', 'PORTÃO'],
    downloadsDirs: [
      path.join(process.env.USERPROFILE || '', 'Downloads'),
      'D:/mods/mds sa/mods the sims',
      'D:/mods/mds sa',
    ],
  },
};

function argStore(): string[] {
  const a = process.argv.find((x) => x.startsWith('--store='));
  if (!a) return ['uberaba', 'ahu', 'pilarzinho', 'portao'];
  return a
    .slice('--store='.length)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function cellStr(ws: any, r: number, c: number) {
  const cell = ws[XLSX.utils.encode_cell({ r, c })];
  if (!cell) return '';
  return String(cell.w ?? cell.v ?? '').trim();
}
function cellNum(ws: any, r: number, c: number): number | null {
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
function detectarSecao(texto: string) {
  const t = texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  if (/materia[\s-]*prima|mat[eé]ria[\s-]*prima/.test(t)) return 'MATERIA_PRIMA';
  if (/embalagem|embalacoes|embalagens/.test(t)) return 'EMBALAGEM';
  if (/bebida/.test(t)) return 'BEBIDA';
  return null;
}
function norm(s: string) {
  return String(s || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function round2(x: number) {
  return Math.round(x * 100) / 100;
}
function round4(x: number) {
  return Math.round(x * 10000) / 10000;
}
function money(x: number) {
  return round2(x).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function findXlsx(store: string): string | null {
  const cfg = STORE_FILES[store];
  if (!cfg) return null;
  for (const dir of cfg.downloadsDirs) {
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.xlsx'))
      .filter((f) =>
        cfg.names.some((n) => f.toUpperCase().includes(n.toUpperCase())),
      )
      .sort((a, b) => {
        // Prefer "(1)" / mais recente por mtime
        const ma = fs.statSync(path.join(dir, a)).mtimeMs;
        const mb = fs.statSync(path.join(dir, b)).mtimeMs;
        return mb - ma;
      });
    if (files[0]) return path.join(dir, files[0]);
  }
  return null;
}

function parseAba(ws: any) {
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  let secao: string | null = null;
  const linhas: Array<{
    linha: number;
    nome: string;
    secao: string;
    qtd: number;
    custo: number | null;
    valorAH: number | null;
    valorCalc: number;
  }> = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const b = cellStr(ws, r, 1);
    const sec = detectarSecao(b) || detectarSecao(cellStr(ws, r, 0));
    if (sec) {
      secao = sec;
      continue;
    }
    if (!secao) continue;
    if (!b || /^total/i.test(b)) continue;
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
      custo,
      valorAH,
      valorCalc: round2((qtd ?? 0) * (custo ?? 0)),
    });
  }
  return linhas;
}

type CompraInfo = {
  n: number;
  media: number | null;
  temFatorSuspeito: boolean;
};

const prisma = new PrismaClient();

async function comprasInfo(
  storeSlug: string,
  ids: string[],
): Promise<Map<string, CompraInfo>> {
  const byProd = await carregarComprasLojaParaCusto(prisma as any, {
    tenantUserId: OWNER,
    storeSlug,
    competencia: COMP,
    estoqueInsumoIds: ids,
  });
  const map = new Map<string, CompraInfo>();
  for (const id of ids) {
    const compras = byProd.get(id) ?? [];
    let q = 0;
    let v = 0;
    let temFatorSuspeito = false;
    for (const c of compras) {
      q += Number(c.quantidade) || 0;
      v += Number(c.valor) || 0;
      if (compraTemFatorUnidadePendente(c)) temFatorSuspeito = true;
    }
    map.set(id, {
      n: compras.length,
      media: q > 0 ? v / q : null,
      temFatorSuspeito,
    });
  }
  return map;
}

function causaProvavel(params: {
  custoPf: number | null;
  custoPlan: number | null;
  qtdPf: number;
  qtdPlan: number;
  valorDiff: number;
  custoAnt: number | null;
  origem: string | null;
  compras: CompraInfo | undefined;
}): string {
  const { custoPf, custoPlan, qtdPf, qtdPlan, valorDiff, custoAnt, origem, compras } =
    params;
  if (custoPf == null) return 'sem custo Platefull';
  if (custoPlan == null) return 'sem custo planilha';

  const deltaCusto = custoPf - custoPlan;
  const efeitoCusto = round2(qtdPf * deltaCusto);
  const efeitoQtd = round2(valorDiff - efeitoCusto);
  const custoDomina = Math.abs(efeitoCusto) >= Math.abs(efeitoQtd);

  if (Math.abs(qtdPf - qtdPlan) > 0.05 && !custoDomina) {
    return `diferença de quantidade (PF ${qtdPf} vs plan ${qtdPlan}; Δcusto≈R$ ${efeitoCusto})`;
  }

  if (compras?.temFatorSuspeito && custoDomina && deltaCusto > 0.05) {
    return `compra com fator de unidade errado (provável; Δcusto≈R$ ${efeitoCusto})`;
  }

  if (compras && compras.n > 0 && compras.media != null && custoDomina) {
    if (Math.abs(compras.media - custoPf) > 0.05) {
      return `média errada (custo PF ≠ média compras; Δcusto≈R$ ${efeitoCusto})`;
    }
    if (Math.abs(compras.media - custoPlan) > 0.05 && deltaCusto > 0.05) {
      return `média das compras > planilha (fator/qtd NF?; Δcusto≈R$ ${efeitoCusto})`;
    }
  }

  if (
    custoAnt != null &&
    Math.abs(custoPf - custoAnt) < 0.05 &&
    deltaCusto > 0.05 &&
    custoDomina
  ) {
    return `custo herdado antigo (Δcusto≈R$ ${efeitoCusto})`;
  }

  if (origem && /PLANILHA|OUTRA_LOJA|HERDADO|MES_ANTERIOR/i.test(origem) && custoDomina) {
    return `custo herdado/planilha acima da referência (Δcusto≈R$ ${efeitoCusto})`;
  }

  if (compras && compras.n === 0 && deltaCusto > 0.05) {
    return `sem compra no mês — custo herdado acima da planilha (Δcusto≈R$ ${efeitoCusto})`;
  }

  if (custoDomina && deltaCusto > 0.05) {
    return `custo PF acima da planilha (Δcusto≈R$ ${efeitoCusto})`;
  }

  return `diferença mista qtd/custo (Δcusto≈R$ ${efeitoCusto}, Δqtd≈R$ ${efeitoQtd})`;
}

async function diagStore(storeSlug: string) {
  const xlsx = findXlsx(storeSlug);
  if (!xlsx) {
    console.log(`\n### ${storeSlug}: planilha não encontrada — pulando`);
    return null;
  }
  const wb = XLSX.readFile(xlsx);
  const aba =
    wb.SheetNames.find((n) => /novembro/i.test(n.trim())) ||
    wb.SheetNames.find((n) => /^nov/i.test(n.trim()));
  if (!aba) {
    console.log(`\n### ${storeSlug}: aba NOVEMBRO não encontrada em ${xlsx}`);
    console.log('  sheets:', wb.SheetNames.join(' | '));
    return null;
  }
  const planilha = parseAba(wb.Sheets[aba]);
  console.log(`\n### ${storeSlug} | planilha=${xlsx} | aba=${JSON.stringify(aba)} | linhas=${planilha.length}`);

  const saldos = await prisma.cmvSaldoEstoque.findMany({
    where: { userId: OWNER, storeSlug, competencia: COMP, qtdFinal: { gt: 0 } },
  });
  const ids = saldos.map((s) => s.estoqueInsumoId);
  const insumos = await prisma.estoqueInsumo.findMany({
    where: { id: { in: ids } },
    select: { id: true, nome: true },
  });
  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER, estoqueInsumoId: { in: ids }, ativo: true },
    select: { estoqueInsumoId: true, secao: true },
  });
  const secaoById = new Map(configs.map((c) => [c.estoqueInsumoId, c.secao]));
  const nomeById = new Map(
    insumos.map((i) => [
      i.id,
      { id: i.id, nome: i.nome, secao: (secaoById.get(i.id) as string | undefined) ?? null },
    ]),
  );
  const saldoAnt = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: OWNER,
      storeSlug,
      competencia: COMP_ANT,
      estoqueInsumoId: { in: ids },
    },
    select: { estoqueInsumoId: true, custoMedio: true },
  });
  const antById = new Map(
    saldoAnt.map((s) => [
      s.estoqueInsumoId,
      s.custoMedio != null ? Number(s.custoMedio) : null,
    ]),
  );
  const compras = await comprasInfo(storeSlug, ids);

  // Index planilha por nome normalizado (agrega se repetir)
  type PlanAgg = {
    nome: string;
    secao: string;
    qtd: number;
    custo: number | null;
    valor: number;
  };
  const planByNorm = new Map<string, PlanAgg>();
  for (const l of planilha) {
    const k = norm(l.nome);
    const valor = l.valorAH != null ? Number(l.valorAH) : l.valorCalc;
    const prev = planByNorm.get(k);
    if (!prev) {
      planByNorm.set(k, {
        nome: l.nome,
        secao: l.secao,
        qtd: l.qtd,
        custo: l.custo,
        valor: round2(valor),
      });
    } else {
      prev.qtd += l.qtd;
      prev.valor = round2(prev.valor + valor);
      if (prev.qtd > 0 && l.custo != null) {
        prev.custo = prev.valor / prev.qtd;
      }
    }
  }

  type Row = {
    produto: string;
    secao: string | null;
    qtdPf: number;
    custoPf: number | null;
    valorPf: number;
    qtdPlan: number;
    custoPlan: number | null;
    valorPlan: number;
    diff: number;
    origem: string | null;
    causa: string;
  };
  const acima: Row[] = [];
  let totalPf = 0;
  let totalPlanMatched = 0;

  for (const s of saldos) {
    const ins = nomeById.get(s.estoqueInsumoId);
    const nome = ins?.nome || s.estoqueInsumoId;
    const qtdPf = Number(s.qtdFinal) || 0;
    const custoPf = s.custoMedio != null ? Number(s.custoMedio) : null;
    const valorPf = round2(qtdPf * (custoPf ?? 0));
    totalPf += valorPf;

    const plan = planByNorm.get(norm(nome));
    if (!plan) continue;
    const valorPlan = plan.valor;
    totalPlanMatched += valorPlan;
    const diff = round2(valorPf - valorPlan);
    if (diff <= 0.05) continue; // só Platefull ACIMA

    acima.push({
      produto: nome,
      secao: ins?.secao ?? plan.secao,
      qtdPf,
      custoPf: custoPf != null ? round4(custoPf) : null,
      valorPf,
      qtdPlan: plan.qtd,
      custoPlan: plan.custo != null ? round4(plan.custo) : null,
      valorPlan,
      diff,
      origem: s.custoOrigem,
      causa: causaProvavel({
        custoPf,
        custoPlan: plan.custo,
        qtdPf,
        qtdPlan: plan.qtd,
        valorDiff: diff,
        custoAnt: antById.get(s.estoqueInsumoId) ?? null,
        origem: s.custoOrigem,
        compras: compras.get(s.estoqueInsumoId),
      }),
    });
  }

  acima.sort((a, b) => b.diff - a.diff);
  const somaDiff = round2(acima.reduce((a, r) => a + r.diff, 0));
  const porCusto = acima
    .map((r) => {
      const dc = (r.custoPf ?? 0) - (r.custoPlan ?? 0);
      return { ...r, efeitoCusto: round2(r.qtdPf * dc) };
    })
    .filter((r) => r.efeitoCusto > 0.05)
    .sort((a, b) => b.efeitoCusto - a.efeitoCusto);
  const somaEfeitoCusto = round2(porCusto.reduce((a, r) => a + r.efeitoCusto, 0));

  console.log(
    `  estoque PF (qtd>0)=R$ ${money(totalPf)} | planilha casada=R$ ${money(totalPlanMatched)} | itens PF>plan=${acima.length} somaΔvalor=R$ ${money(somaDiff)} | efeito só-custo≈R$ ${money(somaEfeitoCusto)}`,
  );
  console.log('\n  --- Top por efeito de CUSTO (qtdPF × (custoPF−custoPlan)) ---');
  console.log(
    '  produto | qtdPF | qtdPlan | custoPF | custoPlan | efeitoCusto R$ | Δvalor | origem | causa',
  );
  for (const r of porCusto.slice(0, 30)) {
    console.log(
      `  ${r.produto} | ${r.qtdPf} | ${r.qtdPlan} | ${r.custoPf ?? 'null'} | ${r.custoPlan ?? 'null'} | ${money(r.efeitoCusto)} | ${money(r.diff)} | ${r.origem} | ${r.causa}`,
    );
  }

  console.log('\n  --- Top por Δ valor estoque (qtd×custo) ---');
  for (const r of acima.slice(0, 20)) {
    console.log(
      `  ${r.produto} | qtd ${r.qtdPf}/${r.qtdPlan} | c ${r.custoPf ?? 'null'}/${r.custoPlan ?? 'null'} | ΔR$ ${money(r.diff)} | ${r.causa}`,
    );
  }

  return {
    storeSlug,
    xlsx,
    aba,
    totalPf: round2(totalPf),
    totalPlanMatched: round2(totalPlanMatched),
    nAcima: acima.length,
    somaDiff,
    acima,
  };
}

async function main() {
  const stores = argStore();
  console.log(`competencia=${COMP} stores=${stores.join(',')}`);
  const results = [];
  for (const s of stores) {
    const r = await diagStore(s);
    if (r) results.push(r);
  }
  const outPath = path.join(process.cwd(), 'tmp', 'diag-platefull-vs-planilha-nov.json');
  fs.writeFileSync(
    outPath,
    JSON.stringify({ geradoEm: new Date().toISOString(), results }, null, 2),
  );
  console.log(`\nJSON=${outPath}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
