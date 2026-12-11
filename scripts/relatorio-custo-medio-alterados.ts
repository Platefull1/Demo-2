/**
 * Relatório read-only: produtos cujo custoMedio mudou no apply nov/dez.
 * Uso: npx tsx --env-file=.env scripts/relatorio-custo-medio-alterados.ts
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const prisma = new PrismaClient();

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

async function main() {
  const backupPath = path.join(
    process.cwd(),
    'tmp',
    'backup-custo-medio-nov-dez-2026-12-11T01-31-29-502Z.json',
  );
  const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8')) as {
    rows: Array<{
      estoqueInsumoId: string;
      loja: string;
      competencia: string;
      produto: string;
      qtdFinal: number;
      custoAntes: number | null;
      custoDepois: number | null;
      origemAntes: string | null;
      origemDepois: string;
    }>;
  };

  const rows = backup.rows.filter((r) => {
    if (r.custoAntes == null && r.custoDepois == null) return false;
    if (r.custoAntes == null || r.custoDepois == null) return true;
    return Math.abs(r.custoAntes - r.custoDepois) > 0.01;
  });

  const ids = [...new Set(rows.map((r) => r.estoqueInsumoId))];
  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER, estoqueInsumoId: { in: ids } },
    select: { estoqueInsumoId: true, secao: true },
  });
  const secaoBy = new Map(configs.map((c) => [c.estoqueInsumoId, c.secao]));

  const itens = rows
    .map((r) => {
      const secao = secaoBy.get(r.estoqueInsumoId) || 'GERAL';
      const dU =
        r.custoDepois == null
          ? -(r.custoAntes ?? 0)
          : r.custoAntes == null
            ? r.custoDepois
            : r.custoDepois - r.custoAntes;
      const impacto = round2(r.qtdFinal * dU);
      return {
        loja: r.loja,
        mes: r.competencia,
        secao,
        produto: r.produto,
        qtd: r.qtdFinal,
        custoAntes: r.custoAntes,
        custoDepois: r.custoDepois,
        deltaUnit: round4(dU),
        impactoEstoque: impacto,
        origemAntes: r.origemAntes,
        origemDepois: r.origemDepois,
      };
    })
    .sort((a, b) => Math.abs(b.impactoEstoque) - Math.abs(a.impactoEstoque));

  const porSecao = {
    MATERIA_PRIMA: { itens: 0, impactoEstoque: 0 },
    EMBALAGEM: { itens: 0, impactoEstoque: 0 },
    BEBIDA: { itens: 0, impactoEstoque: 0 },
  };
  for (const r of itens) {
    const bucket = porSecao[r.secao as keyof typeof porSecao];
    if (!bucket) continue;
    bucket.itens += 1;
    bucket.impactoEstoque += r.impactoEstoque;
  }
  for (const k of Object.keys(porSecao) as Array<keyof typeof porSecao>) {
    porSecao[k].impactoEstoque = round2(porSecao[k].impactoEstoque);
  }
  const totalImpacto = round2(
    Object.values(porSecao).reduce((a, b) => a + b.impactoEstoque, 0),
  );

  const porLojaMes: Record<
    string,
    { n: number; MP: number; EMB: number; BEB: number; total: number }
  > = {};
  for (const r of itens) {
    const k = `${r.loja}|${r.mes}`;
    const b = (porLojaMes[k] ??= { n: 0, MP: 0, EMB: 0, BEB: 0, total: 0 });
    b.n += 1;
    b.total += r.impactoEstoque;
    if (r.secao === 'MATERIA_PRIMA') b.MP += r.impactoEstoque;
    if (r.secao === 'EMBALAGEM') b.EMB += r.impactoEstoque;
    if (r.secao === 'BEBIDA') b.BEB += r.impactoEstoque;
  }
  for (const b of Object.values(porLojaMes)) {
    b.MP = round2(b.MP);
    b.EMB = round2(b.EMB);
    b.BEB = round2(b.BEB);
    b.total = round2(b.total);
  }

  const out = {
    criterio:
      'Produtos com |custoAntes − custoDepois| > R$ 0,01 no apply nov/dez (não inclui só rename de origem)',
    n: itens.length,
    porSecao: {
      ...porSecao,
      TOTAL: { itens: itens.length, impactoEstoque: totalImpacto },
    },
    porLojaMes,
    itens,
  };

  fs.writeFileSync(
    path.join(process.cwd(), 'tmp', 'relatorio-custo-medio-alterados.json'),
    JSON.stringify(out, null, 2),
  );

  const lines = [
    'loja;mes;secao;produto;qtd;custoAntes;custoDepois;deltaUnit;impactoEstoqueR$;origemAntes;origemDepois',
  ];
  for (const r of itens) {
    lines.push(
      [
        r.loja,
        r.mes,
        r.secao,
        `"${r.produto.replace(/"/g, '""')}"`,
        String(r.qtd).replace('.', ','),
        r.custoAntes == null ? '' : String(r.custoAntes).replace('.', ','),
        r.custoDepois == null ? '' : String(r.custoDepois).replace('.', ','),
        String(r.deltaUnit).replace('.', ','),
        String(r.impactoEstoque).replace('.', ','),
        r.origemAntes ?? '',
        r.origemDepois,
      ].join(';'),
    );
  }
  fs.writeFileSync(
    path.join(process.cwd(), 'tmp', 'relatorio-custo-medio-alterados.csv'),
    lines.join('\n'),
    'utf8',
  );

  console.log('\n=== IMPACTO NO VALOR DO ESTOQUE (qtd × Δ custo) ===');
  console.log(
    `  MP:         ${porSecao.MATERIA_PRIMA.itens} itens · R$ ${porSecao.MATERIA_PRIMA.impactoEstoque}`,
  );
  console.log(
    `  Embalagens: ${porSecao.EMBALAGEM.itens} itens · R$ ${porSecao.EMBALAGEM.impactoEstoque}`,
  );
  console.log(
    `  Bebidas:    ${porSecao.BEBIDA.itens} itens · R$ ${porSecao.BEBIDA.impactoEstoque}`,
  );
  console.log(`  TOTAL:     ${itens.length} itens · R$ ${totalImpacto}`);
  console.log('\n=== POR LOJA × MÊS ===');
  for (const [k, b] of Object.entries(porLojaMes)) {
    console.log(
      `  ${k}: n=${b.n} | MP ${b.MP} | Emb ${b.EMB} | Beb ${b.BEB} | Total ${b.total}`,
    );
  }
  console.log('\n=== ITENS (custo medio alterado) ===');
  for (const r of itens) {
    console.log(
      `${r.secao.padEnd(14)} ${r.loja.padEnd(10)} ${r.mes}  ${r.produto.padEnd(32)} ${String(r.custoAntes).padStart(8)} → ${String(r.custoDepois ?? 'null').padStart(8)}  Δu=${String(r.deltaUnit).padStart(8)}  impacto R$ ${r.impactoEstoque}`,
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
