/**
 * DRY-RUN (sem escrever): aplica resolveCustoMedio em nov/2026 e dez/2026
 * para Ahú, Pilarzinho, Portão e Uberaba.
 *
 * Entrega:
 *  a) itens que mudariam (custo atual → novo, qtd, impacto R$)
 *  b) itens que ficariam PENDENTE
 *  c) itens com problema de unidade/fator
 *  d) itens MANUAL encontrados
 *
 * Uso:
 *   npx tsx --env-file=.env scripts/dry-run-custo-medio-nov-dez.ts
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
const COMPETENCIAS = ['2026-11', '2026-12'];
const TOL = 0.01;

const prisma = new PrismaClient();

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

type Mudanca = {
  loja: string;
  storeSlug: string;
  competencia: string;
  produto: string;
  estoqueInsumoId: string;
  qtdFinal: number;
  custoAtual: number | null;
  origemAtual: string | null;
  detalheAtual: string | null;
  custoNovo: number | null;
  origemNova: string;
  detalheNovo: string | null;
  deltaUnit: number | null;
  impactoReais: number | null;
};

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL ausente');
  console.log(`host=${new URL(url).hostname}`);
  console.log('modo=DRY-RUN (zero writes)');
  console.log(`comps=${COMPETENCIAS.join(',')} lojas=${CMV_STORE_SLUGS.join(',')}\n`);

  const mudancas: Mudanca[] = [];
  const pendentes: Mudanca[] = [];
  const fatorUnidade: Mudanca[] = [];
  const manuais: Mudanca[] = [];

  for (const competencia of COMPETENCIAS) {
    for (const storeSlug of CMV_STORE_SLUGS) {
      const saldos = await prisma.cmvSaldoEstoque.findMany({
        where: {
          userId: OWNER,
          storeSlug,
          competencia,
          qtdFinal: { gt: 0 },
        },
      });
      if (!saldos.length) {
        console.log(`  ${storeSlug.padEnd(12)} ${competencia}  (sem saldos qtd>0)`);
        continue;
      }

      const ids = saldos.map((s) => s.estoqueInsumoId);
      const nomes = await prisma.estoqueInsumo.findMany({
        where: { id: { in: ids } },
        select: { id: true, nome: true },
      });
      const nomeById = new Map(nomes.map((n) => [n.id, n.nome]));
      const compras = await carregarComprasLojaParaCusto(prisma, {
        tenantUserId: OWNER,
        storeSlug,
        competencia,
        estoqueInsumoIds: ids,
      });

      let nMud = 0;
      let nPend = 0;
      let nFat = 0;
      let nMan = 0;

      for (const s of saldos) {
        const custoAtual = s.custoMedio != null ? Number(s.custoMedio) : null;
        const qtd = Number(s.qtdFinal);
        const produto = nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId;

        if (s.custoOrigem === 'MANUAL' || s.custoOrigem === 'MANUAL_TRAVADO') {
          nMan++;
          manuais.push({
            loja: storeLabel(storeSlug),
            storeSlug,
            competencia,
            produto,
            estoqueInsumoId: s.estoqueInsumoId,
            qtdFinal: round4(qtd),
            custoAtual: custoAtual != null ? round4(custoAtual) : null,
            origemAtual: s.custoOrigem,
            detalheAtual: s.custoOrigemDetalhe,
            custoNovo: null,
            origemNova: origemManualTravada(s.custoOrigem, s.custoOrigemDetalhe)
              ? 'MANUAL_TRAVADO'
              : '(seria sobrescrito)',
            detalheNovo: s.custoOrigemDetalhe,
            deltaUnit: null,
            impactoReais: null,
          });
        }

        const travado = origemManualTravada(s.custoOrigem, s.custoOrigemDetalhe);
        const resolved = resolveCustoMedio({
          storeSlug,
          competencia,
          manualTravado: travado,
          motivoManual: s.custoOrigemDetalhe,
          custoManual: custoAtual,
          comprasLoja: compras.get(s.estoqueInsumoId) ?? [],
        });

        const row: Mudanca = {
          loja: storeLabel(storeSlug),
          storeSlug,
          competencia,
          produto,
          estoqueInsumoId: s.estoqueInsumoId,
          qtdFinal: round4(qtd),
          custoAtual: custoAtual != null ? round4(custoAtual) : null,
          origemAtual: s.custoOrigem,
          detalheAtual: s.custoOrigemDetalhe,
          custoNovo: resolved.custoMedio != null ? round4(resolved.custoMedio) : null,
          origemNova: resolved.custoOrigem,
          detalheNovo: resolved.custoOrigemDetalhe,
          deltaUnit:
            custoAtual != null && resolved.custoMedio != null
              ? round4(resolved.custoMedio - custoAtual)
              : resolved.custoMedio == null && custoAtual != null
                ? round4(0 - custoAtual)
                : custoAtual == null && resolved.custoMedio != null
                  ? round4(resolved.custoMedio)
                  : null,
          impactoReais: null,
        };
        if (row.deltaUnit != null) {
          row.impactoReais = round2(qtd * row.deltaUnit);
        } else if (custoAtual != null && resolved.custoMedio == null) {
          row.impactoReais = round2(qtd * -custoAtual);
        } else if (custoAtual == null && resolved.custoMedio != null) {
          row.impactoReais = round2(qtd * resolved.custoMedio);
        }

        if (resolved.motivoPendente === 'FATOR_UNIDADE') {
          nFat++;
          fatorUnidade.push(row);
        }

        const sameCusto =
          (custoAtual == null && resolved.custoMedio == null) ||
          (custoAtual != null &&
            resolved.custoMedio != null &&
            Math.abs(custoAtual - resolved.custoMedio) <= TOL);
        const sameOrigem = s.custoOrigem === resolved.custoOrigem;

        if (sameCusto && sameOrigem) continue;

        nMud++;
        mudancas.push(row);

        if (resolved.custoOrigem === 'PENDENTE') {
          nPend++;
          pendentes.push(row);
        }
      }

      console.log(
        `  ${storeSlug.padEnd(12)} ${competencia}  saldos=${saldos.length} mudanca=${nMud} pendente=${nPend} fator=${nFat} manual=${nMan}`,
      );
    }
  }

  // Ordena por impacto abs
  mudancas.sort(
    (a, b) => Math.abs(b.impactoReais ?? 0) - Math.abs(a.impactoReais ?? 0),
  );

  const porLojaMes = new Map<string, { mudanca: number; pendente: number; fator: number; manual: number; impacto: number }>();
  const bump = (loja: string, comp: string, field: 'mudanca' | 'pendente' | 'fator' | 'manual', impacto = 0) => {
    const k = `${loja}|${comp}`;
    const cur = porLojaMes.get(k) ?? { mudanca: 0, pendente: 0, fator: 0, manual: 0, impacto: 0 };
    cur[field] += 1;
    cur.impacto = round2(cur.impacto + impacto);
    porLojaMes.set(k, cur);
  };
  for (const m of mudancas) bump(m.loja, m.competencia, 'mudanca', m.impactoReais ?? 0);
  for (const m of pendentes) bump(m.loja, m.competencia, 'pendente');
  for (const m of fatorUnidade) bump(m.loja, m.competencia, 'fator');
  for (const m of manuais) bump(m.loja, m.competencia, 'manual');

  const outDir = path.join(process.cwd(), 'tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    geradoEm: new Date().toISOString(),
    modo: 'DRY-RUN',
    regra: 'resolveCustoMedio — só compras da loja/mês; sem herança; fator suspeito → PENDENTE',
    competencias: COMPETENCIAS,
    lojas: [...CMV_STORE_SLUGS],
    resumo: {
      mudancas: mudancas.length,
      pendentes: pendentes.length,
      fatorUnidade: fatorUnidade.length,
      manuais: manuais.length,
      impactoTotalReais: round2(
        mudancas.reduce((a, m) => a + (m.impactoReais ?? 0), 0),
      ),
      porLojaMes: [...porLojaMes.entries()]
        .map(([k, v]) => {
          const [loja, competencia] = k.split('|');
          return { loja, competencia, ...v };
        })
        .sort((a, b) =>
          a.competencia === b.competencia
            ? String(a.loja).localeCompare(String(b.loja))
            : String(a.competencia).localeCompare(String(b.competencia)),
        ),
    },
    a_mudancas: mudancas,
    b_pendentes: pendentes,
    c_fatorUnidade: fatorUnidade,
    d_manuais: manuais,
  };

  const jsonPath = path.join(outDir, 'dry-run-custo-medio-nov-dez.json');
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf8');

  const csvPath = path.join(outDir, 'dry-run-custo-medio-nov-dez.csv');
  const header =
    'grupo;loja;competencia;produto;qtdFinal;custoAtual;origemAtual;custoNovo;origemNova;deltaUnit;impactoReais;detalheNovo';
  const lines: string[] = [header];
  const pushCsv = (grupo: string, rows: Mudanca[]) => {
    for (const r of rows) {
      lines.push(
        [
          grupo,
          r.loja,
          r.competencia,
          `"${r.produto.replace(/"/g, '""')}"`,
          String(r.qtdFinal).replace('.', ','),
          r.custoAtual == null ? '' : String(r.custoAtual).replace('.', ','),
          r.origemAtual ?? '',
          r.custoNovo == null ? '' : String(r.custoNovo).replace('.', ','),
          r.origemNova,
          r.deltaUnit == null ? '' : String(r.deltaUnit).replace('.', ','),
          r.impactoReais == null ? '' : String(r.impactoReais).replace('.', ','),
          `"${(r.detalheNovo ?? '').replace(/"/g, '""')}"`,
        ].join(';'),
      );
    }
  };
  pushCsv('A_MUDANCA', mudancas);
  pushCsv('B_PENDENTE', pendentes);
  pushCsv('C_FATOR', fatorUnidade);
  pushCsv('D_MANUAL', manuais);
  fs.writeFileSync(csvPath, lines.join('\n'), 'utf8');

  console.log('\n=== RESUMO DRY-RUN ===');
  console.log(`  a) mudancas: ${mudancas.length}`);
  console.log(`  b) pendentes: ${pendentes.length}`);
  console.log(`  c) fator unidade: ${fatorUnidade.length}`);
  console.log(`  d) manuais: ${manuais.length}`);
  console.log(`  impacto R$ (soma qtd×Δ): ${payload.resumo.impactoTotalReais}`);
  console.log('\nPor loja×mês:');
  for (const row of payload.resumo.porLojaMes) {
    console.log(
      `  ${String(row.loja).padEnd(12)} ${row.competencia}  mud=${row.mudanca} pend=${row.pendente} fat=${row.fator} man=${row.manual} impacto=${row.impacto}`,
    );
  }
  console.log(`\nJSON: ${jsonPath}`);
  console.log(`CSV:  ${csvPath}`);
  console.log('\nNenhuma gravação foi feita. Aguarde aprovação para aplicar.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
