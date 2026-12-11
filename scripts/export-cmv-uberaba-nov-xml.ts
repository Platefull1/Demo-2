/**
 * Levantamento CMV Real — Uberaba nov/2026 em XML.
 * Itens do catálogo + compras + estoque inicial/final + custo médio.
 *
 * npx tsx --env-file=.env.prod-backup scripts/export-cmv-uberaba-nov-xml.ts
 * npx tsx --env-file=.env.prod-backup scripts/export-cmv-uberaba-nov-xml.ts --out=v2
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import {
  quantidadeEValorDeCompra,
  naturezaPorCfop,
} from '../src/lib/nfe/bonificacao';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const STORE = 'uberaba';
const COMP = '2026-11';
const COMP_ANT = '2026-10';
const outSuffix =
  process.argv.find((a) => a.startsWith('--out='))?.split('=')[1] || '';

const prisma = new PrismaClient();

function n(v: unknown): number {
  if (v == null) return 0;
  return typeof v === 'number' ? v : Number(v);
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function esc(s: string | null | undefined): string {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function numAttr(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return '';
  return String(v);
}

async function main() {
  const host = (process.env.DATABASE_URL || '').match(/@([^/?]+)/)?.[1] ?? '?';
  console.log(`host=${host} loja=${STORE} competencia=${COMP}`);

  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER, ativo: true },
    include: {
      estoqueInsumo: { select: { id: true, nome: true, unidade: true } },
    },
    orderBy: [{ secao: 'asc' }, { ordem: 'asc' }],
  });

  const ids = configs.map((c) => c.estoqueInsumoId);

  const [saldosIni, saldosFim, lancs] = await Promise.all([
    prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP_ANT,
        estoqueInsumoId: { in: ids },
      },
    }),
    prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP,
        estoqueInsumoId: { in: ids },
      },
    }),
    prisma.cmvLancamento.findMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        competencia: COMP,
        estoqueInsumoId: { in: ids },
        tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
      },
      include: {
        nfeItem: {
          select: {
            id: true,
            descricao: true,
            cfop: true,
            quantidade: true,
            quantidadeConvertida: true,
            valorLiquido: true,
            valorBruto: true,
            custoUnitario: true,
            fatorConversao: true,
            nota: {
              select: {
                id: true,
                numero: true,
                chaveAcesso: true,
                dataEntrada: true,
                status: true,
                fornecedor: {
                  select: { razaoSocial: true, nomeFantasia: true, cnpj: true },
                },
              },
            },
          },
        },
      },
      orderBy: { data: 'asc' },
    }),
  ]);

  const iniBy = new Map(saldosIni.map((s) => [s.estoqueInsumoId, s]));
  const fimBy = new Map(saldosFim.map((s) => [s.estoqueInsumoId, s]));
  const comprasBy = new Map<string, typeof lancs>();
  for (const l of lancs) {
    const arr = comprasBy.get(l.estoqueInsumoId) ?? [];
    arr.push(l);
    comprasBy.set(l.estoqueInsumoId, arr);
  }

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    `<levantamentoCmvReal loja="${STORE}" lojaLabel="Uberaba" competencia="${COMP}" geradoEm="${new Date().toISOString()}" totalItens="${configs.length}">`,
  );

  let itensComMovimento = 0;
  let totalComprasValor = 0;
  let totalComprasQtd = 0;

  for (const cfg of configs) {
    const id = cfg.estoqueInsumoId;
    const ini = iniBy.get(id);
    const fim = fimBy.get(id);
    const compras = comprasBy.get(id) ?? [];

    const estoqueInicial = round4(n(ini?.qtdFinal));
    const estoqueFinal = round4(n(fim?.qtdFinal));
    const custoMedioInicial =
      ini?.custoMedio != null ? round4(n(ini.custoMedio)) : null;
    const custoMedioFinal =
      fim?.custoMedio != null ? round4(n(fim.custoMedio)) : null;

    let comprasQtd = 0;
    let comprasValor = 0;
    const compraXml: string[] = [];

    for (const l of compras) {
      const q = n(l.quantidade);
      const v = n(l.valorTotal);
      const compra = quantidadeEValorDeCompra({
        quantidade: q,
        valor: v,
        cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
      });
      comprasQtd += compra.quantidade;
      comprasValor += compra.valor;

      const unit =
        compra.quantidade > 0 ? round4(compra.valor / compra.quantidade) : null;
      const nota = l.nfeItem?.nota;
      const dataIso =
        (nota?.dataEntrada ?? l.data)?.toISOString?.() ??
        String(nota?.dataEntrada ?? l.data);

      const cfop = l.nfeItem?.cfop ?? null;
      const bonificacao = naturezaPorCfop(cfop) === 'BONIFICACAO';
      compraXml.push(
        [
          `      <compra`,
          ` idLancamento="${esc(l.id)}"`,
          ` tipo="${esc(l.tipo)}"`,
          ` data="${esc(dataIso.slice(0, 10))}"`,
          ` quantidade="${numAttr(round4(compra.quantidade))}"`,
          ` valor="${numAttr(round2(compra.valor))}"`,
          ` custoUnitario="${numAttr(unit)}"`,
          ` cfop="${esc(cfop)}"`,
          ` bonificacao="${bonificacao}"`,
          ` nfeNumero="${esc(nota?.numero != null ? String(nota.numero) : '')}"`,
          ` nfeChave="${esc(nota?.chaveAcesso)}"`,
          ` emitente="${esc(nota?.fornecedor?.nomeFantasia || nota?.fornecedor?.razaoSocial)}"`,
          ` emitenteCnpj="${esc(nota?.fornecedor?.cnpj)}"`,
          ` descricaoNf="${esc(l.nfeItem?.descricao)}"`,
          ` nfeStatus="${esc(nota?.status)}"`,
          ` />`,
        ].join(''),
      );
    }

    comprasQtd = round4(comprasQtd);
    comprasValor = round2(comprasValor);
    totalComprasQtd += comprasQtd;
    totalComprasValor += comprasValor;

    const entradasQtd = estoqueInicial + comprasQtd;
    const entradasValor =
      estoqueInicial * (custoMedioInicial ?? 0) + comprasValor;
    // Valor médio do período (ponderado: estoque inicial + compras).
    // Se não houver entradas, usa custo médio final/inicial gravado.
    const valorMedio =
      entradasQtd > 0
        ? round4(entradasValor / entradasQtd)
        : custoMedioFinal ?? custoMedioInicial;

    if (
      estoqueInicial > 0 ||
      estoqueFinal > 0 ||
      comprasQtd > 0 ||
      comprasValor > 0
    ) {
      itensComMovimento += 1;
    }

    lines.push(
      [
        `  <item`,
        ` id="${esc(id)}"`,
        ` nome="${esc(cfg.estoqueInsumo.nome)}"`,
        ` secao="${esc(cfg.secao)}"`,
        ` unidade="${esc(cfg.unidade)}"`,
        ` ordem="${cfg.ordem}"`,
        ` estoqueInicial="${numAttr(estoqueInicial)}"`,
        ` custoMedioInicial="${numAttr(custoMedioInicial)}"`,
        ` custoOrigemInicial="${esc(ini?.custoOrigem ?? '')}"`,
        ` estoqueFinal="${numAttr(estoqueFinal)}"`,
        ` custoMedioFinal="${numAttr(custoMedioFinal)}"`,
        ` custoOrigemFinal="${esc(fim?.custoOrigem ?? '')}"`,
        ` valorMedio="${numAttr(valorMedio)}"`,
        ` comprasQtd="${numAttr(comprasQtd)}"`,
        ` comprasValor="${numAttr(comprasValor)}"`,
        ` qtdCompras="${compras.length}"`,
        `>`,
      ].join(''),
    );
    lines.push(`    <compras total="${compras.length}">`);
    if (compraXml.length === 0) {
      lines.push('      <!-- sem compras no período -->');
    } else {
      lines.push(...compraXml);
    }
    lines.push('    </compras>');
    lines.push('  </item>');
  }

  lines.push(
    `  <totais itensCatalogo="${configs.length}" itensComMovimento="${itensComMovimento}" comprasQtd="${round4(totalComprasQtd)}" comprasValor="${round2(totalComprasValor)}" />`,
  );
  lines.push('</levantamentoCmvReal>');

  const outDir = path.join(process.cwd(), 'docs');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const baseName = outSuffix
    ? `cmv-real-uberaba-${COMP}-${outSuffix}`
    : `cmv-real-uberaba-${COMP}`;
  const outPath = path.join(outDir, `${baseName}.xml`);
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');

  console.log(`XML gerado: ${outPath}`);
  console.log(
    `itens=${configs.length} comMovimento=${itensComMovimento} comprasValor=${round2(totalComprasValor)}`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
