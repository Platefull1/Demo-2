/**
 * Checagem permanente: custoMedio do saldo vs média ponderada das compras
 * da própria loja no mês (regra resolveCustoMedio).
 *
 * Exit 0 se 0 divergências; exit 1 caso contrário.
 *
 * Uso:
 *   npx tsx --env-file=.env scripts/check-custo-medio-loja.ts
 *   npx tsx --env-file=.env scripts/check-custo-medio-loja.ts --comp=2026-11,2026-12
 *   npx tsx --env-file=.env scripts/check-custo-medio-loja.ts --store=uberaba --comp=2026-11
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { carregarComprasLojaParaCusto } from '../src/lib/nfe/carregar-compras-custo';
import {
  origemManualTravada,
  resolveCustoMedio,
} from '../src/lib/nfe/resolve-custo-medio';
import { CMV_STORE_SLUGS, storeLabel } from '../src/lib/nfe/lojas';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const TOL = 0.01;

const prisma = new PrismaClient();

function argList(name: string): string[] | null {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  if (!a) return null;
  return a
    .slice(name.length + 3)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

async function main() {
  const stores = argList('store') ?? [...CMV_STORE_SLUGS];
  const compsArg = argList('comp');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL ausente');
  console.log(`host=${new URL(url).hostname}`);
  console.log(`lojas=${stores.join(',')}`);

  const pairs = await prisma.cmvSaldoEstoque.groupBy({
    by: ['storeSlug', 'competencia'],
    where: {
      userId: OWNER,
      storeSlug: { in: stores },
      ...(compsArg ? { competencia: { in: compsArg } } : {}),
      qtdFinal: { gt: 0 },
    },
    _count: true,
  });
  pairs.sort((a, b) =>
    a.competencia === b.competencia
      ? a.storeSlug.localeCompare(b.storeSlug)
      : a.competencia.localeCompare(b.competencia),
  );
  console.log(`pares=${pairs.length}\n`);

  type Div = {
    loja: string;
    competencia: string;
    produto: string;
    atual: number | null;
    esperado: number | null;
    origemAtual: string | null;
    origemEsperada: string;
    detalhe: string | null;
    delta: number | null;
  };
  const divergencias: Div[] = [];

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
    const compras = await carregarComprasLojaParaCusto(prisma, {
      tenantUserId: OWNER,
      storeSlug: p.storeSlug,
      competencia: p.competencia,
      estoqueInsumoIds: ids,
    });

    let nDiv = 0;
    for (const s of saldos) {
      const travado = origemManualTravada(s.custoOrigem, s.custoOrigemDetalhe);
      const resolved = resolveCustoMedio({
        storeSlug: p.storeSlug,
        competencia: p.competencia,
        manualTravado: travado,
        motivoManual: s.custoOrigemDetalhe,
        custoManual: s.custoMedio != null ? Number(s.custoMedio) : null,
        comprasLoja: compras.get(s.estoqueInsumoId) ?? [],
      });
      const atual = s.custoMedio != null ? Number(s.custoMedio) : null;
      const esp = resolved.custoMedio;
      const sameOrigem = s.custoOrigem === resolved.custoOrigem;
      const sameCusto =
        (atual == null && esp == null) ||
        (atual != null && esp != null && Math.abs(atual - esp) <= TOL);
      if (sameCusto && sameOrigem) continue;
      nDiv++;
      divergencias.push({
        loja: storeLabel(p.storeSlug),
        competencia: p.competencia,
        produto: nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId,
        atual: atual != null ? round4(atual) : null,
        esperado: esp != null ? round4(esp) : null,
        origemAtual: s.custoOrigem,
        origemEsperada: resolved.custoOrigem,
        detalhe: resolved.custoOrigemDetalhe,
        delta:
          atual != null && esp != null ? round4(atual - esp) : null,
      });
    }
    console.log(
      `  ${p.storeSlug.padEnd(12)} ${p.competencia}  saldos=${saldos.length} divergencias=${nDiv}`,
    );
  }

  const outDir = path.join(process.cwd(), 'tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'check-custo-medio-loja.json');
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        geradoEm: new Date().toISOString(),
        tolerancia: TOL,
        divergencias: divergencias.length,
        itens: divergencias,
      },
      null,
      2,
    ),
  );

  console.log(`\nDIVERGENCIAS=${divergencias.length}`);
  console.log(`JSON=${outPath}`);
  if (divergencias.length > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
