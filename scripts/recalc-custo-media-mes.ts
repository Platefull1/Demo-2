/**
 * Recalcula custoMedio de TODOS os saldos CMV Real para a média ponderada
 * das compras do mês (NFs + manuais), em todas as lojas e competências.
 *
 * Uso:
 *   npx tsx --env-file=.env.prod-backup scripts/recalc-custo-media-mes.ts
 *   npx tsx --env-file=.env.prod-backup scripts/recalc-custo-media-mes.ts --execute --confirm-prod
 */
import { config } from 'dotenv';
config({ path: '.env.local' });
config({ path: '.env' });

import { PrismaClient, type CmvCustoOrigem } from '@prisma/client';
import { quantidadeEValorDeCompra, ignorarNoCustoDoSaldo } from '../src/lib/nfe/bonificacao';
import {
  mediaPonderadaCompras,
  resolverUmCusto,
  type MediaMesHit,
} from '../src/lib/nfe/importar-saldo-custo-resolve';
import { storeLabel } from '../src/lib/nfe/lojas';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const EXECUTE = process.argv.includes('--execute');
const CONFIRM_PROD = process.argv.includes('--confirm-prod');

const PRODUCTION_DATABASE_HOSTS = [
  'ep-odd-sunset-ac2loti5-pooler.sa-east-1.aws.neon.tech',
  'ep-odd-sunset-ac2loti5.sa-east-1.aws.neon.tech',
  process.env.PRODUCTION_DATABASE_HOST,
].filter(Boolean) as string[];

const prisma = new PrismaClient();

function databaseHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    throw new Error('DATABASE_URL inválida');
  }
}

async function mediasDoMes(params: {
  storeSlug: string;
  competencia: string;
  estoqueInsumoIds: string[];
}): Promise<{
  loja: Map<string, MediaMesHit>;
  grupo: Map<string, MediaMesHit>;
}> {
  const loja = new Map<string, MediaMesHit>();
  const grupo = new Map<string, MediaMesHit>();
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

  type Acc = { partes: Array<{ quantidade: number; valor: number }>; storeSlug: string };
  const accLoja = new Map<string, Acc>();
  const accGrupo = new Map<string, Acc>();

  const push = (map: Map<string, Acc>, id: string, storeSlug: string, q: number, v: number) => {
    const cur = map.get(id) ?? { partes: [], storeSlug };
    cur.partes.push({ quantidade: q, valor: v });
    if (!map.has(id)) cur.storeSlug = storeSlug;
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
    push(accGrupo, l.estoqueInsumoId, l.storeSlug, compra.quantidade, compra.valor);
    if (l.storeSlug === params.storeSlug) {
      push(accLoja, l.estoqueInsumoId, l.storeSlug, compra.quantidade, compra.valor);
    }
  }

  for (const [id, acc] of accLoja) {
    const m = mediaPonderadaCompras(acc.partes);
    if (!m) continue;
    loja.set(id, {
      custo: m.custo,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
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
      storeSlug: acc.storeSlug,
      competencia: params.competencia,
      nCompras: m.nCompras,
      qtdTotal: m.qtdTotal,
      valorTotal: m.valorTotal,
    });
  }
  return { loja, grupo };
}

async function custoOutraLoja(
  storeSlug: string,
  competencia: string,
  ids: string[],
): Promise<Map<string, { custo: number; storeSlug: string }>> {
  const out = new Map<string, { custo: number; storeSlug: string }>();
  const rows = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: OWNER,
      competencia,
      estoqueInsumoId: { in: ids },
      storeSlug: { not: storeSlug },
      custoMedio: { gt: 0 },
    },
    select: { estoqueInsumoId: true, storeSlug: true, custoMedio: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
  });
  for (const r of rows) {
    if (out.has(r.estoqueInsumoId)) continue;
    const c = Number(r.custoMedio);
    if (c > 0) out.set(r.estoqueInsumoId, { custo: c, storeSlug: r.storeSlug });
  }
  return out;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL ausente');
  const host = databaseHost(url);
  console.log(`host=${host}`);
  console.log(`modo=${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}`);

  if (PRODUCTION_DATABASE_HOSTS.includes(host) && EXECUTE && !CONFIRM_PROD) {
    console.error('\nABORTADO: produção. Use --execute --confirm-prod\n');
    process.exit(1);
  }

  const pairs = await prisma.cmvSaldoEstoque.groupBy({
    by: ['storeSlug', 'competencia'],
    where: { userId: OWNER, qtdFinal: { gt: 0 } },
    _count: true,
  });
  pairs.sort((a, b) =>
    a.competencia === b.competencia
      ? a.storeSlug.localeCompare(b.storeSlug)
      : a.competencia.localeCompare(b.competencia),
  );

  console.log(`Combinações loja×mês com saldo>0: ${pairs.length}\n`);

  let totalMudou = 0;
  let totalGravados = 0;
  let totalCandidatos = 0;

  for (const p of pairs) {
    const saldos = await prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: OWNER,
        storeSlug: p.storeSlug,
        competencia: p.competencia,
        qtdFinal: { gt: 0 },
      },
    });
    const ids = saldos.map((s) => s.estoqueInsumoId);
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
    const outra = await custoOutraLoja(p.storeSlug, p.competencia, ids);

    // Competência anterior (para desfazer ULTIMA_COMPRA_GRUPO sem compra local)
    const [y, m] = p.competencia.split('-').map(Number);
    const dAnt = new Date(Date.UTC(y!, m! - 1, 1));
    dAnt.setUTCMonth(dAnt.getUTCMonth() - 1);
    const compAnt = `${dAnt.getUTCFullYear()}-${String(dAnt.getUTCMonth() + 1).padStart(2, '0')}`;
    const saldosAnt = await prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: OWNER,
        storeSlug: p.storeSlug,
        competencia: compAnt,
        estoqueInsumoId: { in: ids },
        custoMedio: { gt: 0 },
      },
      select: { estoqueInsumoId: true, custoMedio: true, custoOrigem: true },
    });
    const antById = new Map(
      saldosAnt.map((x) => [
        x.estoqueInsumoId,
        { custo: Number(x.custoMedio), origem: x.custoOrigem },
      ]),
    );

    let mudouPar = 0;
    const samples: string[] = [];

    for (const s of saldos) {
      totalCandidatos++;
      const nome = nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId;
      const antigo = s.custoMedio != null ? Number(s.custoMedio) : null;

      let novoCusto: number | null = null;
      let novoOrigem: CmvCustoOrigem | null = null;
      let novoDetalhe: string | null = null;

      const mediaLoja = loja.get(s.estoqueInsumoId);
      if (mediaLoja) {
        // Regra principal: média ponderada das compras da própria loja no mês
        novoCusto = mediaLoja.custo;
        novoOrigem = 'MEDIA_MES_LOJA';
        novoDetalhe = `Média ${mediaLoja.nCompras} compra(s) ${storeLabel(p.storeSlug)} ${p.competencia}`;
      } else if (
        s.custoOrigem === 'ULTIMA_COMPRA_GRUPO' ||
        s.custoOrigem === 'ULTIMA_COMPRA_LOJA' ||
        s.custoOrigem === 'MEDIA_MES_GRUPO'
      ) {
        // Sem compra local: não herdar preço de outra loja — volta ao custo do mês anterior
        const ant = antById.get(s.estoqueInsumoId);
        if (ant && ant.custo > 0) {
          novoCusto = ant.custo;
          novoOrigem = 'PLANILHA_MES_ANTERIOR';
          novoDetalhe = `Sem compra ${p.competencia} — mantido de ${compAnt}`;
        } else if (s.custoOrigem === 'PENDENTE' || antigo == null) {
          const resolved = resolverUmCusto({
            nomeProduto: nome,
            estoqueInsumoId: s.estoqueInsumoId,
            competencia: p.competencia,
            mediaLoja: loja,
            mediaGrupo: grupo,
            outraLoja: outra,
          });
          if (resolved.custoMedio != null && resolved.custoOrigem) {
            novoCusto = resolved.custoMedio;
            novoOrigem = resolved.custoOrigem as CmvCustoOrigem;
            novoDetalhe = resolved.custoOrigemDetalhe;
          }
        }
      } else if (s.custoOrigem === 'PENDENTE' || antigo == null || !(antigo > 0)) {
        const resolved = resolverUmCusto({
          nomeProduto: nome,
          estoqueInsumoId: s.estoqueInsumoId,
          competencia: p.competencia,
          mediaLoja: loja,
          mediaGrupo: grupo,
          outraLoja: outra,
        });
        if (resolved.custoMedio != null && resolved.custoOrigem) {
          novoCusto = resolved.custoMedio;
          novoOrigem = resolved.custoOrigem as CmvCustoOrigem;
          novoDetalhe = resolved.custoOrigemDetalhe;
        }
      }

      if (novoCusto == null || !novoOrigem) continue;

      const mesmaOrigem = s.custoOrigem === novoOrigem;
      const mesmoCusto = antigo != null && Math.abs(antigo - novoCusto) < 0.00005;
      if (mesmoCusto && mesmaOrigem) continue;

      mudouPar++;
      totalMudou++;
      if (samples.length < 5 || /abacaxi|stella/i.test(nome)) {
        samples.push(
          `    ${nome}: ${antigo?.toFixed(4) ?? 'null'} (${s.custoOrigem}) → ${novoCusto.toFixed(4)} (${novoOrigem}) ${novoDetalhe ?? ''}`,
        );
      }

      if (EXECUTE) {
        await prisma.cmvSaldoEstoque.update({
          where: { id: s.id },
          data: {
            custoMedio: novoCusto,
            custoOrigem: novoOrigem,
            custoOrigemDetalhe: novoDetalhe,
          },
        });
        totalGravados++;
      }
    }

    console.log(
      `  ${p.storeSlug.padEnd(12)} ${p.competencia}  saldos=${saldos.length} mediaLoja=${loja.size} aMudar=${mudouPar}`,
    );
    for (const line of samples) console.log(line);
  }

  console.log('\nResumo:');
  console.log(`  candidatos (saldo>0): ${totalCandidatos}`);
  console.log(`  a mudar p/ média mês: ${totalMudou}`);
  if (EXECUTE) {
    console.log(`  gravados: ${totalGravados}`);
  } else {
    console.log('  Dry-run. Rode com --execute --confirm-prod para gravar.');
  }
  console.log(`(storeLabel check ${storeLabel('uberaba')})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
