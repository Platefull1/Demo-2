import 'dotenv/config';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';

config({ path: '.env.local' });
const prisma = new PrismaClient();

async function main() {
  for (const store of ['uberaba']) {
    for (const comp of ['2026-09', '2026-10', '2026-11']) {
      const rows = await prisma.cmvSaldoEstoque.findMany({
        where: { storeSlug: store, competencia: comp },
        include: {
          estoqueInsumo: { select: { nome: true } },
        },
      });
      const comQtd = rows.filter((r) => Number(r.qtdFinal) > 0);
      const valor = comQtd.reduce(
        (s, r) => s + Number(r.qtdFinal) * (Number(r.custoMedio) || 0),
        0,
      );
      const origens = {};
      const custos = {};
      for (const r of rows) {
        origens[r.origem] = (origens[r.origem] || 0) + 1;
        custos[r.custoOrigem] = (custos[r.custoOrigem] || 0) + 1;
      }
      const updated = rows.length
        ? new Date(Math.max(...rows.map((r) => +new Date(r.updatedAt)))).toISOString()
        : null;
      console.log(
        JSON.stringify({
          store,
          comp,
          total: rows.length,
          comQtd: comQtd.length,
          valor: Math.round(valor * 100) / 100,
          origens,
          custos,
          updated,
        }),
      );
    }
  }

  // Compare Oct final vs what Nov would use as initial (same rows)
  const out = await prisma.cmvSaldoEstoque.findMany({
    where: { storeSlug: 'uberaba', competencia: '2026-10' },
    include: { estoqueInsumo: { select: { nome: true } } },
    orderBy: { estoqueInsumo: { nome: 'asc' } },
  });
  const nov = await prisma.cmvSaldoEstoque.findMany({
    where: { storeSlug: 'uberaba', competencia: '2026-11' },
    include: { estoqueInsumo: { select: { nome: true } } },
  });
  const novMap = new Map(nov.map((r) => [r.estoqueInsumoId, r]));

  console.log('\n--- amostra out (com qtd>0) top 15 por valor ---');
  const ranked = out
    .map((r) => ({
      nome: r.estoqueInsumo.nome,
      qtd: Number(r.qtdFinal),
      custo: r.custoMedio != null ? Number(r.custoMedio) : null,
      origem: r.origem,
      custoOrigem: r.custoOrigem,
      novQtd: novMap.has(r.estoqueInsumoId)
        ? Number(novMap.get(r.estoqueInsumoId).qtdFinal)
        : null,
    }))
    .filter((r) => r.qtd > 0)
    .sort((a, b) => b.qtd * (b.custo || 0) - a.qtd * (a.custo || 0))
    .slice(0, 15);
  for (const r of ranked) console.log(JSON.stringify(r));

  console.log('\n--- nov tem linhas próprias?', nov.length);
  if (nov.length) {
    const sample = nov
      .filter((r) => Number(r.qtdFinal) > 0)
      .slice(0, 10)
      .map((r) => ({
        nome: r.estoqueInsumo.nome,
        qtd: Number(r.qtdFinal),
        custo: r.custoMedio != null ? Number(r.custoMedio) : null,
        origem: r.origem,
      }));
    console.log(JSON.stringify(sample, null, 2));
  }

  const fech = await prisma.cmvFechamento.findMany({
    where: { storeSlug: 'uberaba', competencia: { in: ['2026-10', '2026-11'] } },
    select: { competencia: true, status: true, updatedAt: true },
  });
  console.log('\nfechamentos', fech);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
