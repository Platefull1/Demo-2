/** Totais Uberaba nov — leitura. */
import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const label = process.argv[2] || 'totais';

async function main() {
  const saldos = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: OWNER,
      storeSlug: 'uberaba',
      competencia: '2026-11',
      qtdFinal: { gt: 0 },
    },
    select: {
      qtdFinal: true,
      custoMedio: true,
      custoOrigem: true,
      estoqueInsumoId: true,
    },
  });
  const nomes = await prisma.estoqueInsumo.findMany({
    where: { id: { in: saldos.map((s) => s.estoqueInsumoId) } },
    select: { id: true, nome: true },
  });
  const nomeById = new Map(nomes.map((n) => [n.id, n.nome]));

  let valor = 0;
  let nNull = 0;
  const orig: Record<string, number> = {};
  const herdados: Array<{
    produto: string;
    qtd: number;
    custo: number | null;
    origem: string | null;
    impacto: number;
  }> = [];

  for (const s of saldos) {
    const q = Number(s.qtdFinal) || 0;
    const c = s.custoMedio != null ? Number(s.custoMedio) : null;
    const o = s.custoOrigem || 'null';
    orig[o] = (orig[o] || 0) + 1;
    if (c == null || !(c > 0)) nNull += 1;
    else valor += q * c;
    if (o === 'HERDADO_LOJA') {
      herdados.push({
        produto: nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId,
        qtd: q,
        custo: c != null ? Math.round(c * 10000) / 10000 : null,
        origem: o,
        impacto: Math.round(q * (c ?? 0) * 100) / 100,
      });
    }
  }
  herdados.sort((a, b) => b.impacto - a.impacto);
  console.log(
    JSON.stringify(
      {
        label,
        n: saldos.length,
        valor: Math.round(valor * 100) / 100,
        nNull,
        orig,
        herdadosN: herdados.length,
        herdados,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
