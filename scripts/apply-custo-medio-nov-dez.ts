/**
 * Backup + aplica resolveCustoMedio em nov/2026 e dez/2026 (4 lojas).
 *
 * Uso:
 *   npx tsx --env-file=.env scripts/apply-custo-medio-nov-dez.ts
 *   npx tsx --env-file=.env scripts/apply-custo-medio-nov-dez.ts --execute --confirm-prod
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient, type CmvCustoOrigem } from '@prisma/client';
import { carregarComprasLojaParaCusto } from '../src/lib/nfe/carregar-compras-custo';
import {
  origemManualTravada,
  resolveCustoMedio,
} from '../src/lib/nfe/resolve-custo-medio';
import { CMV_STORE_SLUGS, storeLabel } from '../src/lib/nfe/lojas';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const COMPETENCIAS = ['2026-11', '2026-12'];
const EXECUTE = process.argv.includes('--execute');
const CONFIRM_PROD = process.argv.includes('--confirm-prod');
const PRODUCTION_HOSTS = [
  'ep-odd-sunset-ac2loti5-pooler.sa-east-1.aws.neon.tech',
  'ep-odd-sunset-ac2loti5.sa-east-1.aws.neon.tech',
];

const prisma = new PrismaClient();

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL ausente');
  const host = new URL(url).hostname;
  console.log(`host=${host}`);
  console.log(`modo=${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}`);

  if (PRODUCTION_HOSTS.includes(host) && EXECUTE && !CONFIRM_PROD) {
    console.error('\nABORTADO: produção. Use --execute --confirm-prod\n');
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(process.cwd(), 'tmp');
  fs.mkdirSync(outDir, { recursive: true });

  type Row = {
    id: string;
    storeSlug: string;
    loja: string;
    competencia: string;
    estoqueInsumoId: string;
    produto: string;
    qtdFinal: number;
    custoAntes: number | null;
    origemAntes: string | null;
    detalheAntes: string | null;
    custoDepois: number | null;
    origemDepois: string;
    detalheDepois: string | null;
    motivoPendente: string | null;
    revisao?: string;
  };

  const backup: Row[] = [];
  const revisao: Array<Record<string, unknown>> = [];
  const beforeByKey = new Map<string, { count: number; valorEstoque: number }>();
  const afterByKey = new Map<string, { count: number; valorEstoque: number; pendCount: number; pendValor: number }>();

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
        console.log(`  ${storeSlug.padEnd(12)} ${competencia}  (sem saldos)`);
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

      const key = `${storeLabel(storeSlug)}|${competencia}`;
      const before = { count: saldos.length, valorEstoque: 0 };
      for (const s of saldos) {
        before.valorEstoque +=
          Number(s.qtdFinal) * (s.custoMedio != null ? Number(s.custoMedio) : 0);
      }
      before.valorEstoque = round2(before.valorEstoque);
      beforeByKey.set(key, before);

      let updated = 0;
      const after = { count: saldos.length, valorEstoque: 0, pendCount: 0, pendValor: 0 };

      for (const s of saldos) {
        const produto = nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId;
        const custoAntes = s.custoMedio != null ? Number(s.custoMedio) : null;
        const qtd = Number(s.qtdFinal);
        const travado = origemManualTravada(s.custoOrigem, s.custoOrigemDetalhe);
        const resolved = resolveCustoMedio({
          storeSlug,
          competencia,
          manualTravado: travado,
          motivoManual: s.custoOrigemDetalhe,
          custoManual: custoAntes,
          comprasLoja: compras.get(s.estoqueInsumoId) ?? [],
        });

        let detalhe = resolved.custoOrigemDetalhe;
        if (
          resolved.custoOrigem === 'PENDENTE' &&
          custoAntes != null &&
          custoAntes > 0
        ) {
          const ant = `Custo anterior R$ ${custoAntes.toFixed(4)}`;
          detalhe = detalhe ? `${detalhe} · ${ant}` : ant;
        }

        let revisaoNota: string | undefined;
        if (/a[cç][uú]car/i.test(produto) && resolved.motivoPendente === 'FATOR_UNIDADE') {
          revisaoNota =
            'AÇÚCAR: NF 1771905 FD fator=1 — corrigir fator; aplicado PENDENTE';
        }
        if (
          /cerveja original lata/i.test(produto) &&
          s.custoOrigem === 'MANUAL'
        ) {
          revisaoNota = `MANUAL sem trava → PENDENTE; valor antigo ${custoAntes} para confirmar com gerente`;
        }

        const row: Row = {
          id: s.id,
          storeSlug,
          loja: storeLabel(storeSlug),
          competencia,
          estoqueInsumoId: s.estoqueInsumoId,
          produto,
          qtdFinal: round4(qtd),
          custoAntes: custoAntes != null ? round4(custoAntes) : null,
          origemAntes: s.custoOrigem,
          detalheAntes: s.custoOrigemDetalhe,
          custoDepois: resolved.custoMedio != null ? round4(resolved.custoMedio) : null,
          origemDepois: resolved.custoOrigem,
          detalheDepois: detalhe,
          motivoPendente: resolved.motivoPendente,
          revisao: revisaoNota,
        };
        backup.push(row);
        if (revisaoNota) {
          revisao.push({
            ...row,
            revisao: revisaoNota,
          });
        }

        const same =
          ((custoAntes == null && resolved.custoMedio == null) ||
            (custoAntes != null &&
              resolved.custoMedio != null &&
              Math.abs(custoAntes - resolved.custoMedio) < 0.00005)) &&
          s.custoOrigem === resolved.custoOrigem &&
          String(s.custoOrigemDetalhe ?? '') === String(detalhe ?? '');

        if (!same && EXECUTE) {
          await prisma.cmvSaldoEstoque.update({
            where: { id: s.id },
            data: {
              custoMedio: resolved.custoMedio,
              custoOrigem: resolved.custoOrigem as CmvCustoOrigem,
              custoOrigemDetalhe: detalhe,
            },
          });
          updated++;
        } else if (!same) {
          updated++;
        }

        const custoFinal = resolved.custoMedio;
        after.valorEstoque += qtd * (custoFinal ?? 0);
        if (resolved.custoOrigem === 'PENDENTE' || custoFinal == null) {
          after.pendCount += 1;
          after.pendValor += qtd * (custoAntes ?? 0);
        }
      }
      after.valorEstoque = round2(after.valorEstoque);
      after.pendValor = round2(after.pendValor);
      afterByKey.set(key, after);

      console.log(
        `  ${storeSlug.padEnd(12)} ${competencia}  saldos=${saldos.length} aAtualizar=${updated} pend=${after.pendCount}`,
      );
    }
  }

  const backupPath = path.join(outDir, `backup-custo-medio-nov-dez-${stamp}.json`);
  const revisaoPath = path.join(outDir, `revisao-custo-medio-nov-dez-${stamp}.json`);
  const summaryPath = path.join(outDir, `apply-custo-medio-nov-dez-summary-${stamp}.json`);

  const summary = {
    geradoEm: new Date().toISOString(),
    modo: EXECUTE ? 'EXECUTE' : 'DRY-RUN',
    host,
    competencias: COMPETENCIAS,
    lojas: [...CMV_STORE_SLUGS],
    antes: Object.fromEntries(beforeByKey),
    depois: Object.fromEntries(afterByKey),
    totalBackupRows: backup.length,
    revisaoCount: revisao.length,
  };

  fs.writeFileSync(backupPath, JSON.stringify({ summary, rows: backup }, null, 2));
  fs.writeFileSync(revisaoPath, JSON.stringify({ revisao }, null, 2));
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));

  // CSV backup
  const csvPath = path.join(outDir, `backup-custo-medio-nov-dez-${stamp}.csv`);
  const header =
    'loja;competencia;produto;qtdFinal;custoAntes;origemAntes;custoDepois;origemDepois;detalheDepois;revisao';
  const lines = [header];
  for (const r of backup) {
    lines.push(
      [
        r.loja,
        r.competencia,
        `"${r.produto.replace(/"/g, '""')}"`,
        String(r.qtdFinal).replace('.', ','),
        r.custoAntes == null ? '' : String(r.custoAntes).replace('.', ','),
        r.origemAntes ?? '',
        r.custoDepois == null ? '' : String(r.custoDepois).replace('.', ','),
        r.origemDepois,
        `"${(r.detalheDepois ?? '').replace(/"/g, '""')}"`,
        `"${(r.revisao ?? '').replace(/"/g, '""')}"`,
      ].join(';'),
    );
  }
  fs.writeFileSync(csvPath, lines.join('\n'), 'utf8');

  console.log('\n=== ANTES / DEPOIS (valor estoque qtd×custo) ===');
  for (const [k, b] of beforeByKey) {
    const a = afterByKey.get(k)!;
    console.log(
      `  ${k}: estoque R$ ${b.valorEstoque} → ${a.valorEstoque} | PENDENTE ${a.pendCount} itens (R$ ${a.pendValor} não valorizado c/ custo anterior)`,
    );
  }
  console.log(`\nBackup: ${backupPath}`);
  console.log(`CSV:    ${csvPath}`);
  console.log(`Revisão: ${revisaoPath}`);
  if (!EXECUTE) {
    console.log('\nDry-run. Rode com --execute --confirm-prod para gravar.');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
