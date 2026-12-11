/**
 * Dry-run (default) / apply (--execute): restaura custos nullados em Uberaba/nov
 * a partir do backup, com origem HERDADO_LOJA (ou COMPRA_LOJA para AÇÚCAR se ok).
 *
 * Não aplica OUTRA_LOJA / planilha de outra loja.
 *
 *   npx tsx --env-file=.env scripts/dry-run-restaurar-herdado-uberaba.ts
 *   npx tsx --env-file=.env scripts/dry-run-restaurar-herdado-uberaba.ts --execute
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const BACKUP =
  'tmp/backup-custo-medio-nov-dez-2026-12-11T01-31-29-502Z.json';
const STORE = 'uberaba';
const COMP = '2026-11';
const EXECUTE = process.argv.includes('--execute');

const prisma = new PrismaClient();

type BackupRow = {
  id: string;
  storeSlug: string;
  competencia: string;
  estoqueInsumoId: string;
  produto: string;
  qtdFinal: number;
  custoAntes: number | null;
  origemAntes: string | null;
  detalheAntes: string | null;
  custoDepois: number | null;
  origemDepois: string | null;
  motivoPendente?: string | null;
};

function isOutraLoja(row: BackupRow): boolean {
  const o = String(row.origemAntes || '');
  const d = String(row.detalheAntes || '');
  if (o === 'OUTRA_LOJA' || o.includes('OUTRA_LOJA')) return true;
  if (/outra\s*loja/i.test(d)) return true;
  // Planilha/saldo explicitamente de outra loja
  if (/Ah[uú]|Pilarzinho|Port[aã]o/i.test(d) && /loja|saldo|herdad|planilha/i.test(d)) {
    return true;
  }
  return false;
}

async function main() {
  const raw = JSON.parse(fs.readFileSync(BACKUP, 'utf8')) as {
    rows: BackupRow[];
  };
  const nulls = raw.rows.filter(
    (r) =>
      r.storeSlug === STORE &&
      r.competencia === COMP &&
      r.custoDepois == null &&
      r.custoAntes != null &&
      Number(r.custoAntes) > 0,
  );

  console.log(`backup=${BACKUP}`);
  console.log(`modo=${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`candidatos nullados com custoAntes=${nulls.length}`);

  const atuais = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: OWNER,
      storeSlug: STORE,
      competencia: COMP,
      estoqueInsumoId: { in: nulls.map((r) => r.estoqueInsumoId) },
    },
  });
  const atualById = new Map(atuais.map((s) => [s.estoqueInsumoId, s]));

  const restaurar: Array<{
    produto: string;
    estoqueInsumoId: string;
    qtd: number;
    custoAntes: number;
    origemAntes: string | null;
    detalheAntes: string | null;
    origemNova: 'HERDADO_LOJA' | 'COMPRA_LOJA';
    detalheNovo: string;
    custoAtual: number | null;
    origemAtual: string | null;
    impacto: number;
    revisao?: string;
  }> = [];
  const pularOutraLoja: typeof restaurar = [];
  const jaOk: string[] = [];
  const acucarNota: string[] = [];

  for (const r of nulls) {
    const atual = atualById.get(r.estoqueInsumoId);
    const custoAtual = atual?.custoMedio != null ? Number(atual.custoMedio) : null;
    const qtd = Number(atual?.qtdFinal ?? r.qtdFinal ?? 0);
    const custoAntes = Number(r.custoAntes);

    if (isOutraLoja(r)) {
      pularOutraLoja.push({
        produto: r.produto,
        estoqueInsumoId: r.estoqueInsumoId,
        qtd,
        custoAntes,
        origemAntes: r.origemAntes,
        detalheAntes: r.detalheAntes,
        origemNova: 'HERDADO_LOJA',
        detalheNovo: '',
        custoAtual,
        origemAtual: atual?.custoOrigem ?? null,
        impacto: qtd * custoAntes,
      });
      continue;
    }

    const nomeNorm = r.produto
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toUpperCase()
      .trim();
    const isAcucar = nomeNorm === 'ACUCAR';
    const isCervejaOriginal = /CERVEJA ORIGINAL LATA/i.test(r.produto);

    // AÇÚCAR: MEDIA_MES_LOJA + qCom=20 → COMPRA_LOJA (não altera fator aqui)
    if (isAcucar && (r.origemAntes === 'MEDIA_MES_LOJA' || r.origemAntes === 'COMPRA_LOJA')) {
      acucarNota.push(
        `AÇÚCAR backup=${custoAntes} origemAntes=${r.origemAntes} → proposto COMPRA_LOJA (quantity_items/qCom=20, commercial_unit/uCom=FD; fator 1 OK se qCom=20; NÃO alterando fator agora)`,
      );
      restaurar.push({
        produto: r.produto,
        estoqueInsumoId: r.estoqueInsumoId,
        qtd,
        custoAntes,
        origemAntes: r.origemAntes,
        detalheAntes: r.detalheAntes,
        origemNova: 'COMPRA_LOJA',
        detalheNovo: r.detalheAntes || 'Média compras Uberaba nov/2026',
        custoAtual,
        origemAtual: atual?.custoOrigem ?? null,
        impacto: Math.round(qtd * custoAntes * 100) / 100,
      });
      continue;
    }

    if (custoAtual != null && Math.abs(custoAtual - custoAntes) < 0.00005) {
      jaOk.push(r.produto);
      continue;
    }

    restaurar.push({
      produto: r.produto,
      estoqueInsumoId: r.estoqueInsumoId,
      qtd,
      custoAntes,
      origemAntes: r.origemAntes,
      detalheAntes: r.detalheAntes,
      origemNova: 'HERDADO_LOJA',
      detalheNovo: isCervejaOriginal
        ? 'Herdado Uberaba out/2026 (MANUAL legado sem trava → revisão)'
        : `Herdado Uberaba out/2026 (backup ${r.origemAntes})`,
      custoAtual,
      origemAtual: atual?.custoOrigem ?? null,
      impacto: Math.round(qtd * custoAntes * 100) / 100,
      revisao: isCervejaOriginal
        ? 'MANUAL sem trava → HERDADO_LOJA; confirmar com gerente'
        : undefined,
    });
  }

  // Garante CERVEJA ORIGINAL LATA na lista de revisão mesmo se já classificada
  const revisao = restaurar.filter(
    (x) => x.revisao || /CERVEJA ORIGINAL LATA/i.test(x.produto),
  );

  const impactoTotal = Math.round(
    restaurar.reduce((a, x) => a + x.impacto, 0) * 100,
  ) / 100;

  console.log('\n=== RESTAURAR ===');
  console.log(`n=${restaurar.length} impactoEstoque≈R$ ${impactoTotal}`);
  for (const x of restaurar.sort((a, b) => b.impacto - a.impacto)) {
    console.log(
      `  ${x.produto.padEnd(32)} qtd=${x.qtd}  ${x.custoAtual ?? 'null'}→${x.custoAntes}  ${x.origemNova}  ΔR$ ${x.impacto}  (antes:${x.origemAntes})`,
    );
  }

  console.log('\n=== PULAR (OUTRA_LOJA / saldo outra loja) ===');
  console.log(`n=${pularOutraLoja.length}`);
  for (const x of pularOutraLoja) {
    console.log(
      `  ${x.produto}  origem=${x.origemAntes}  detalhe=${x.detalheAntes}  custo=${x.custoAntes}`,
    );
  }
  if (!pularOutraLoja.length) {
    console.log('  (nenhum — nenhuma origem OUTRA_LOJA no backup dos nullados)');
  }

  console.log('\n=== AÇÚCAR ===');
  for (const n of acucarNota) console.log(' ', n);

  console.log('\n=== REVISÃO ===');
  for (const x of revisao) {
    console.log(`  ${x.produto}: ${x.revisao || 'revisar'} custo=${x.custoAntes}`);
  }

  console.log('\n=== JÁ OK (custo já igual ao backup) ===');
  console.log(jaOk.length ? jaOk.join(', ') : '(nenhum)');

  const out = {
    geradoEm: new Date().toISOString(),
    modo: EXECUTE ? 'EXECUTE' : 'DRY-RUN',
    backup: BACKUP,
    restaurar,
    pularOutraLoja,
    revisao,
    acucarNota,
    impactoTotal,
  };
  const outPath = path.join(
    process.cwd(),
    'tmp',
    'dry-run-restaurar-herdado-uberaba.json',
  );
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(`\nJSON=${outPath}`);

  if (!EXECUTE) {
    console.log('\nDry-run apenas — nada gravado. Passe --execute para aplicar.');
    return;
  }

  // Apply exige enum HERDADO_LOJA no banco
  let applied = 0;
  for (const x of restaurar) {
    const r = await prisma.cmvSaldoEstoque.updateMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP,
        estoqueInsumoId: x.estoqueInsumoId,
      },
      data: {
        custoMedio: x.custoAntes,
        custoOrigem: x.origemNova as any,
        custoOrigemDetalhe: x.detalheNovo,
      },
    });
    applied += r.count;
  }
  console.log(`\nAPLICADO rows=${applied}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
