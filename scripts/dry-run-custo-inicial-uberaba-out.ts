/**
 * Dry-run: alinha custoMedio do saldo Uberaba 2026-10 aos custos da planilha.
 * NÃO grava no banco. Gera relatório + backup dos valores atuais.
 *
 * CSV esperado: docs/custo_inicial_planilha_out2026.csv
 * colunas: nome, secao, estoqueInicialPlanilha, custoMedioInicialPlanilha
 *
 * npx tsx --env-file=.env.prod-backup scripts/dry-run-custo-inicial-uberaba-out.ts
 * npx tsx --env-file=.env.prod-backup scripts/dry-run-custo-inicial-uberaba-out.ts --csv=caminho.csv
 *
 * Para aplicar (só depois de conferir): adicione --execute
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { Prisma, PrismaClient } from '@prisma/client';
import { normalizarDescricao } from '../src/lib/nfe/normalize';
import { matchNomeProdutoLista } from '../src/lib/nfe/match-nome-produto';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const STORE = 'uberaba';
const COMP = '2026-10';

const ALIASES: Record<string, string> = {
  'CREME MORANGO': 'RECHEIO DE MORANGO',
  'RECHEIO DE MORANGO': 'CREME MORANGO',
  'CARNE BOV DESFIADA': 'COSTELA',
  COSTELA: 'CARNE BOV DESFIADA',
};

const prisma = new PrismaClient();
const execute = process.argv.includes('--execute');
const csvArg = process.argv.find((a) => a.startsWith('--csv='))?.split('=')[1];

function n(v: unknown): number {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return v;
  let s = String(v).trim().replace(/\s/g, '');
  // BR: 1.234,56 | EN/planilha: 33.881702 | inteiro: 4
  if (s.includes(',') && s.includes('.')) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  return Number(s);
}

function parseCsv(text: string): Array<{
  nome: string;
  secao: string;
  estoqueInicialPlanilha: number;
  custoMedioInicialPlanilha: number;
}> {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  const header = lines[0]!.split(/[;,]/).map((h) =>
    h.trim().toLowerCase().replace(/"/g, ''),
  );
  const iNome = header.findIndex((h) => h === 'nome' || h === 'item' || h === 'produto');
  const iSecao = header.findIndex((h) => h === 'secao' || h === 'seção' || h === 'seccao');
  const iEst = header.findIndex((h) =>
    h.includes('estoque') || h === 'qtd' || h.includes('inicial'),
  );
  const iCusto = header.findIndex(
    (h) =>
      h.includes('custo') ||
      h.includes('medi') ||
      h === 'customedioinicialplanilha',
  );
  if (iNome < 0 || iCusto < 0) {
    throw new Error(
      `CSV sem colunas nome/custo. Header: ${header.join(' | ')}`,
    );
  }
  const rows = [];
  for (const line of lines.slice(1)) {
    const cols = splitCsvLine(line);
    const nome = cols[iNome] ?? '';
    if (!nome) continue;
    rows.push({
      nome,
      secao: iSecao >= 0 ? cols[iSecao] ?? '' : '',
      estoqueInicialPlanilha: iEst >= 0 ? n(cols[iEst]) : NaN,
      custoMedioInicialPlanilha: n(cols[iCusto]),
    });
  }
  return rows;
}

/** Split CSV line respecting quoted fields (e.g. "CHÁ LIMÃO 1,5"). */
function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if ((ch === ',' || ch === ';') && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cols.push(cur.trim());
  return cols;
}

async function main() {
  const csvPath = path.resolve(
    csvArg || path.join(process.cwd(), 'docs', 'custo_inicial_planilha_out2026.csv'),
  );
  if (!fs.existsSync(csvPath)) {
    console.error(`CSV nao encontrado: ${csvPath}`);
    console.error(
      'Coloque o arquivo em docs/custo_inicial_planilha_out2026.csv ou passe --csv=caminho',
    );
    process.exit(2);
  }

  const planRows = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  console.log(`CSV: ${csvPath} (${planRows.length} linhas)`);
  console.log(`modo=${execute ? 'EXECUTE' : 'DRY-RUN'} loja=${STORE} competencia=${COMP}`);

  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER },
    include: { estoqueInsumo: { select: { id: true, nome: true } } },
  });
  const catalogo = configs.map((c) => ({
    id: c.estoqueInsumoId,
    nome: c.estoqueInsumo.nome,
    nomeNormalizado: normalizarDescricao(c.estoqueInsumo.nome),
    secao: c.secao,
  }));

  const saldos = await prisma.cmvSaldoEstoque.findMany({
    where: { userId: OWNER, storeSlug: STORE, competencia: COMP },
  });
  const saldoById = new Map(saldos.map((s) => [s.estoqueInsumoId, s]));

  const outDir = path.join(process.cwd(), 'docs');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const backupPath = path.join(outDir, 'backup-saldo-2026-10-uberaba.json');
  const backup = saldos.map((s) => ({
    id: s.id,
    estoqueInsumoId: s.estoqueInsumoId,
    qtdFinal: Number(s.qtdFinal),
    custoMedio: s.custoMedio != null ? Number(s.custoMedio) : null,
    custoOrigem: s.custoOrigem,
    custoOrigemDetalhe: s.custoOrigemDetalhe,
    origem: s.origem,
    updatedAt: s.updatedAt.toISOString(),
  }));
  fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2), 'utf8');
  console.log(`Backup: ${backupPath} (${backup.length} saldos)`);

  type Diff = {
    nomePlanilha: string;
    nomePlatefull: string | null;
    estoqueInsumoId: string | null;
    match: string;
    custoAtual: number | null;
    custoNovo: number | null;
    delta: number | null;
    secaoPlanilha: string;
  };
  const diffs: Diff[] = [];
  const semMatch: string[] = [];

  for (const row of planRows) {
    if (!Number.isFinite(row.custoMedioInicialPlanilha)) {
      semMatch.push(`${row.nome} (custo invalido)`);
      continue;
    }
    let m = matchNomeProdutoLista(row.nome, catalogo);
    if (m.status === 'nao_encontrado') {
      const alias = ALIASES[normalizarDescricao(row.nome).toUpperCase()];
      if (alias) m = matchNomeProdutoLista(alias, catalogo);
      // tenta alias reverso pelo nome normalizado
      if (m.status === 'nao_encontrado') {
        const norm = normalizarDescricao(row.nome).toUpperCase();
        for (const [a, b] of Object.entries(ALIASES)) {
          if (normalizarDescricao(a).toUpperCase() === norm) {
            m = matchNomeProdutoLista(b, catalogo);
            if (m.status !== 'nao_encontrado') break;
          }
        }
      }
    }
    if (m.status === 'nao_encontrado' || !m.item) {
      semMatch.push(row.nome);
      diffs.push({
        nomePlanilha: row.nome,
        nomePlatefull: null,
        estoqueInsumoId: null,
        match: 'nao_encontrado',
        custoAtual: null,
        custoNovo: row.custoMedioInicialPlanilha,
        delta: null,
        secaoPlanilha: row.secao,
      });
      continue;
    }
    const saldo = saldoById.get(m.item.id);
    const custoAtual = saldo?.custoMedio != null ? Number(saldo.custoMedio) : null;
    const custoNovo = row.custoMedioInicialPlanilha;
    diffs.push({
      nomePlanilha: row.nome,
      nomePlatefull: m.item.nome,
      estoqueInsumoId: m.item.id,
      match: m.status,
      custoAtual,
      custoNovo,
      delta:
        custoAtual != null
          ? Math.round((custoNovo - custoAtual) * 10000) / 10000
          : null,
      secaoPlanilha: row.secao,
    });
  }

  const mudam = diffs.filter(
    (d) =>
      d.estoqueInsumoId &&
      d.custoNovo != null &&
      (d.custoAtual == null || Math.abs((d.custoAtual ?? 0) - d.custoNovo) > 1e-6),
  );

  const reportPath = path.join(outDir, 'dry-run-custo-inicial-uberaba-out-2026-10.json');
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        meta: {
          loja: STORE,
          competencia: COMP,
          csv: csvPath,
          modo: execute ? 'EXECUTE' : 'DRY-RUN',
          geradoEm: new Date().toISOString(),
          totalPlanilha: planRows.length,
          casados: diffs.filter((d) => d.estoqueInsumoId).length,
          aAlterar: mudam.length,
          semMatch: semMatch.length,
        },
        semMatch,
        alteracoes: mudam,
        todos: diffs,
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`Relatorio: ${reportPath}`);
  console.log(
    `casados=${diffs.filter((d) => d.estoqueInsumoId).length} aAlterar=${mudam.length} semMatch=${semMatch.length}`,
  );
  for (const d of mudam.slice(0, 15)) {
    console.log(
      `  ${d.nomePlatefull}: ${d.custoAtual ?? 'null'} -> ${d.custoNovo} (delta=${d.delta})`,
    );
  }
  if (mudam.length > 15) console.log(`  ... +${mudam.length - 15} itens`);

  if (!execute) {
    console.log('\nDry-run concluido. Confira o relatorio e rode com --execute para gravar.');
    return;
  }

  let updated = 0;
  for (const d of mudam) {
    if (!d.estoqueInsumoId || d.custoNovo == null) continue;
    const r = await prisma.cmvSaldoEstoque.updateMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP,
        estoqueInsumoId: d.estoqueInsumoId,
      },
      data: {
        custoMedio: new Prisma.Decimal(d.custoNovo),
        custoOrigem: 'PLANILHA',
        custoOrigemDetalhe: 'custo_inicial_planilha_out2026',
      },
    });
    updated += r.count;
  }
  console.log(`EXECUTE: ${updated} saldo(s) atualizados.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
