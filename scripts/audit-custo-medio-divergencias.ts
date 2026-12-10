/**
 * Read-only: pente fino de custo médio CMV Real — todas as lojas × meses.
 *
 * Critérios (itens com qtdFinal > 0, ou seja, entram na contagem/fechamento):
 *  A) Tem compra na loja no mês e |custo − média loja| > tol
 *  B) Sem compra na loja, mas grupo tem média no mês e |custo − média grupo| > tol
 *  C) Sem compra loja/grupo e custo nulo/pendente
 *
 * Uso:
 *   npx tsx --env-file=.env scripts/audit-custo-medio-divergencias.ts
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { quantidadeEValorDeCompra, ignorarNoCustoDoSaldo } from '../src/lib/nfe/bonificacao';
import { mediaPonderadaCompras } from '../src/lib/nfe/importar-saldo-custo-resolve';
import { storeLabel } from '../src/lib/nfe/lojas';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const tolArg = process.argv.find((a) => a.startsWith('--tol='));
const TOL = Number(tolArg?.split('=')[1] || '0.01'); // R$ 0,01
const INCLUDE_ZERO = process.argv.includes('--include-zero');

const prisma = new PrismaClient();

type MediaHit = {
  custo: number;
  nCompras: number;
  qtdTotal: number;
  valorTotal: number;
};

type Divergencia = {
  tipo: 'A_VS_MEDIA_LOJA' | 'B_VS_MEDIA_GRUPO' | 'C_SEM_CUSTO';
  storeSlug: string;
  loja: string;
  competencia: string;
  estoqueInsumoId: string;
  produto: string;
  secao: string | null;
  qtdFinal: number;
  custoAtual: number | null;
  custoOrigem: string | null;
  custoOrigemDetalhe: string | null;
  referencia: number | null;
  referenciaFonte: string | null;
  delta: number | null;
  deltaAbs: number | null;
  nComprasLoja: number;
  nComprasGrupo: number;
  detalhe: string;
};

function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

async function mediasDoMes(params: {
  competencia: string;
  estoqueInsumoIds: string[];
  storeSlug: string;
}): Promise<{ loja: Map<string, MediaHit>; grupo: Map<string, MediaHit> }> {
  const loja = new Map<string, MediaHit>();
  const grupo = new Map<string, MediaHit>();
  if (!params.estoqueInsumoIds.length) return { loja, grupo };

  const lancs = await prisma.cmvLancamento.findMany({
    where: {
      userId: OWNER,
      competencia: params.competencia,
      estoqueInsumoId: { in: params.estoqueInsumoIds },
      tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
    },
    select: {
      estoqueInsumoId: true,
      storeSlug: true,
      quantidade: true,
      valorTotal: true,
      tipo: true,
      nfeItem: { select: { cfop: true, alertas: true } },
    },
  });

  type Acc = { partes: Array<{ quantidade: number; valor: number }> };
  const accLoja = new Map<string, Acc>();
  const accGrupo = new Map<string, Acc>();

  const push = (map: Map<string, Acc>, id: string, q: number, v: number) => {
    const cur = map.get(id) ?? { partes: [] };
    cur.partes.push({ quantidade: q, valor: v });
    map.set(id, cur);
  };

  for (const l of lancs) {
    if (l.tipo === 'COMPRA_NFE' && l.nfeItem) {
      if (ignorarNoCustoDoSaldo({ cfop: l.nfeItem.cfop, alertas: l.nfeItem.alertas })) continue;
    }
    const compra = quantidadeEValorDeCompra({
      quantidade: Number(l.quantidade),
      valor: Number(l.valorTotal),
      cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
    });
    if (!Number.isFinite(compra.quantidade) || !Number.isFinite(compra.valor)) continue;
    if (compra.quantidade === 0 && compra.valor === 0) continue;
    push(accGrupo, l.estoqueInsumoId, compra.quantidade, compra.valor);
    if (l.storeSlug === params.storeSlug) {
      push(accLoja, l.estoqueInsumoId, compra.quantidade, compra.valor);
    }
  }

  for (const [id, acc] of accLoja) {
    const m = mediaPonderadaCompras(acc.partes);
    if (!m) continue;
    loja.set(id, {
      custo: m.custo,
      nCompras: m.nCompras,
      qtdTotal: m.qtdTotal,
      valorTotal: m.valorTotal,
    });
  }
  for (const [id, acc] of accGrupo) {
    const m = mediaPonderadaCompras(acc.partes);
    if (!m) continue;
    grupo.set(id, {
      custo: m.custo,
      nCompras: m.nCompras,
      qtdTotal: m.qtdTotal,
      valorTotal: m.valorTotal,
    });
  }
  return { loja, grupo };
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL ausente');
  console.log(`tol=R$ ${TOL}`);
  console.log(`host=${new URL(url).hostname}`);
  console.log(`qtdFinal>0 only=${!INCLUDE_ZERO}`);
  console.log('modo=READ-ONLY\n');

  const pairs = await prisma.cmvSaldoEstoque.groupBy({
    by: ['storeSlug', 'competencia'],
    where: { userId: OWNER },
    _count: true,
  });
  pairs.sort((a, b) =>
    a.competencia === b.competencia
      ? a.storeSlug.localeCompare(b.storeSlug)
      : a.competencia.localeCompare(b.competencia),
  );

  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER, ativo: true },
    select: { estoqueInsumoId: true, secao: true },
  });
  const secaoById = new Map(configs.map((c) => [c.estoqueInsumoId, c.secao]));

  const divergencias: Divergencia[] = [];
  let totalSaldos = 0;
  let totalComQtd = 0;

  for (const p of pairs) {
    const saldos = await prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: OWNER,
        storeSlug: p.storeSlug,
        competencia: p.competencia,
      },
      select: {
        estoqueInsumoId: true,
        qtdFinal: true,
        custoMedio: true,
        custoOrigem: true,
        custoOrigemDetalhe: true,
      },
    });
    if (!saldos.length) continue;

    const ids = [...new Set(saldos.map((s) => s.estoqueInsumoId))];
    const nomes = await prisma.estoqueInsumo.findMany({
      where: { id: { in: ids } },
      select: { id: true, nome: true },
    });
    const nomeById = new Map(nomes.map((n) => [n.id, n.nome]));

    const { loja, grupo } = await mediasDoMes({
      storeSlug: p.storeSlug,
      competencia: p.competencia,
      estoqueInsumoIds: ids,
    });

    let nA = 0;
    let nB = 0;
    let nC = 0;

    for (const s of saldos) {
      totalSaldos++;
      const qtdFinal = Number(s.qtdFinal);
      if (!INCLUDE_ZERO && !(qtdFinal > 0)) continue;
      totalComQtd++;

      const custoAtual = s.custoMedio != null ? Number(s.custoMedio) : null;
      const mediaL = loja.get(s.estoqueInsumoId);
      const mediaG = grupo.get(s.estoqueInsumoId);
      const produto = nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId;
      const secao = secaoById.get(s.estoqueInsumoId) ?? null;

      if (mediaL) {
        const delta = custoAtual == null ? null : custoAtual - mediaL.custo;
        const deltaAbs = delta == null ? Infinity : Math.abs(delta);
        if (custoAtual == null || deltaAbs > TOL) {
          nA++;
          divergencias.push({
            tipo: 'A_VS_MEDIA_LOJA',
            storeSlug: p.storeSlug,
            loja: storeLabel(p.storeSlug),
            competencia: p.competencia,
            estoqueInsumoId: s.estoqueInsumoId,
            produto,
            secao,
            qtdFinal,
            custoAtual: custoAtual != null ? round4(custoAtual) : null,
            custoOrigem: s.custoOrigem,
            custoOrigemDetalhe: s.custoOrigemDetalhe,
            referencia: round4(mediaL.custo),
            referenciaFonte: `média ${mediaL.nCompras} compra(s) loja`,
            delta: delta != null ? round4(delta) : null,
            deltaAbs: custoAtual == null ? null : round4(deltaAbs),
            nComprasLoja: mediaL.nCompras,
            nComprasGrupo: mediaG?.nCompras ?? 0,
            detalhe: `Platefull ${custoAtual ?? 'null'} vs média loja ${round4(mediaL.custo)} (q=${round4(mediaL.qtdTotal)} v=${round4(mediaL.valorTotal)})`,
          });
        }
        continue;
      }

      // Sem compra local
      if (mediaG) {
        const delta = custoAtual == null ? null : custoAtual - mediaG.custo;
        const deltaAbs = delta == null ? Infinity : Math.abs(delta);
        if (custoAtual == null || deltaAbs > TOL) {
          nB++;
          divergencias.push({
            tipo: 'B_VS_MEDIA_GRUPO',
            storeSlug: p.storeSlug,
            loja: storeLabel(p.storeSlug),
            competencia: p.competencia,
            estoqueInsumoId: s.estoqueInsumoId,
            produto,
            secao,
            qtdFinal,
            custoAtual: custoAtual != null ? round4(custoAtual) : null,
            custoOrigem: s.custoOrigem,
            custoOrigemDetalhe: s.custoOrigemDetalhe,
            referencia: round4(mediaG.custo),
            referenciaFonte: `média ${mediaG.nCompras} compra(s) grupo`,
            delta: delta != null ? round4(delta) : null,
            deltaAbs: custoAtual == null ? null : round4(deltaAbs),
            nComprasLoja: 0,
            nComprasGrupo: mediaG.nCompras,
            detalhe: `Sem compra na loja. Platefull ${custoAtual ?? 'null'} vs média grupo ${round4(mediaG.custo)}. Origem atual: ${s.custoOrigem ?? 'null'} (${s.custoOrigemDetalhe ?? ''})`,
          });
        }
        continue;
      }

      if (custoAtual == null || !(custoAtual > 0) || s.custoOrigem === 'PENDENTE') {
        nC++;
        divergencias.push({
          tipo: 'C_SEM_CUSTO',
          storeSlug: p.storeSlug,
          loja: storeLabel(p.storeSlug),
          competencia: p.competencia,
          estoqueInsumoId: s.estoqueInsumoId,
          produto,
          secao,
          qtdFinal,
          custoAtual: custoAtual != null ? round4(custoAtual) : null,
          custoOrigem: s.custoOrigem,
          custoOrigemDetalhe: s.custoOrigemDetalhe,
          referencia: null,
          referenciaFonte: null,
          delta: null,
          deltaAbs: null,
          nComprasLoja: 0,
          nComprasGrupo: 0,
          detalhe: 'Saldo com qtd>0 sem custo válido e sem compras no mês (loja/grupo)',
        });
      }
    }

    console.log(
      `  ${p.storeSlug.padEnd(12)} ${p.competencia}  saldos=${saldos.length} A=${nA} B=${nB} C=${nC}`,
    );
  }

  divergencias.sort((a, b) => {
    if (a.competencia !== b.competencia) return a.competencia.localeCompare(b.competencia);
    if (a.storeSlug !== b.storeSlug) return a.storeSlug.localeCompare(b.storeSlug);
    if (a.tipo !== b.tipo) return a.tipo.localeCompare(b.tipo);
    return (b.deltaAbs ?? 0) - (a.deltaAbs ?? 0);
  });

  const porLojaMesTipo = new Map<string, { A: number; B: number; C: number }>();
  for (const d of divergencias) {
    const k = `${d.loja}|${d.competencia}`;
    const cur = porLojaMesTipo.get(k) ?? { A: 0, B: 0, C: 0 };
    if (d.tipo === 'A_VS_MEDIA_LOJA') cur.A++;
    else if (d.tipo === 'B_VS_MEDIA_GRUPO') cur.B++;
    else cur.C++;
    porLojaMesTipo.set(k, cur);
  }

  const outDir = path.join(process.cwd(), 'tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'audit-custo-medio-divergencias.json');
  const payload = {
    geradoEm: new Date().toISOString(),
    toleranciaReais: TOL,
    criterio: {
      escopo: INCLUDE_ZERO ? 'todos saldos' : 'somente qtdFinal > 0',
      A: 'Tem compra na loja no mês e custo ≠ média ponderada loja',
      B: 'Sem compra na loja; grupo tem média no mês e custo ≠ média grupo (ex.: herança do mês anterior)',
      C: 'qtd>0 sem custo válido e sem compras loja/grupo no mês',
    },
    resumo: {
      paresLojaMes: pairs.length,
      totalSaldos,
      saldosComQtd: totalComQtd,
      divergentes: divergencias.length,
      porTipo: {
        A: divergencias.filter((d) => d.tipo === 'A_VS_MEDIA_LOJA').length,
        B: divergencias.filter((d) => d.tipo === 'B_VS_MEDIA_GRUPO').length,
        C: divergencias.filter((d) => d.tipo === 'C_SEM_CUSTO').length,
      },
      porLojaMes: [...porLojaMesTipo.entries()]
        .map(([k, v]) => {
          const [loja, competencia] = k.split('|');
          return { loja, competencia, ...v, total: v.A + v.B + v.C };
        })
        .sort((a, b) =>
          a.competencia === b.competencia
            ? a.loja!.localeCompare(b.loja!)
            : a.competencia!.localeCompare(b.competencia!),
        ),
    },
    divergencias,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');

  const csvPath = path.join(outDir, 'audit-custo-medio-divergencias.csv');
  const header = [
    'tipo',
    'loja',
    'competencia',
    'secao',
    'produto',
    'qtdFinal',
    'custoAtual',
    'referencia',
    'referenciaFonte',
    'delta',
    'custoOrigem',
    'custoOrigemDetalhe',
    'nComprasLoja',
    'nComprasGrupo',
    'detalhe',
  ].join(';');
  const lines = divergencias.map((d) =>
    [
      d.tipo,
      d.loja,
      d.competencia,
      d.secao ?? '',
      `"${d.produto.replace(/"/g, '""')}"`,
      String(d.qtdFinal).replace('.', ','),
      d.custoAtual == null ? '' : String(d.custoAtual).replace('.', ','),
      d.referencia == null ? '' : String(d.referencia).replace('.', ','),
      `"${(d.referenciaFonte ?? '').replace(/"/g, '""')}"`,
      d.delta == null ? '' : String(d.delta).replace('.', ','),
      d.custoOrigem ?? '',
      `"${(d.custoOrigemDetalhe ?? '').replace(/"/g, '""')}"`,
      d.nComprasLoja,
      d.nComprasGrupo,
      `"${d.detalhe.replace(/"/g, '""')}"`,
    ].join(';'),
  );
  fs.writeFileSync(csvPath, [header, ...lines].join('\n'), 'utf8');

  console.log('\nResumo:');
  console.log(`  saldos totais: ${totalSaldos}`);
  console.log(`  com qtd>0: ${totalComQtd}`);
  console.log(`  DIVERGENTES: ${divergencias.length}`);
  console.log(`    A (vs média loja): ${payload.resumo.porTipo.A}`);
  console.log(`    B (vs média grupo): ${payload.resumo.porTipo.B}`);
  console.log(`    C (sem custo): ${payload.resumo.porTipo.C}`);
  console.log(`\nJSON: ${outPath}`);
  console.log(`CSV:  ${csvPath}`);

  const cebola = divergencias.filter((d) => /cebola.*crocante/i.test(d.produto));
  console.log('\nSpotlight CEBOLA CROCANTE nas divergências:');
  for (const c of cebola) {
    console.log(
      `  ${c.loja} ${c.competencia} [${c.tipo}] atual=${c.custoAtual} ref=${c.referencia} (${c.referenciaFonte}) | ${c.custoOrigemDetalhe}`,
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
