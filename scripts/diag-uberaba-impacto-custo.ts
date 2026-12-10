/**
 * Read-only: impacto de custoFinal=última compra vs média ponderada — Uberaba.
 * npx tsx --env-file=.env.prod-backup scripts/diag-uberaba-impacto-custo.ts --comp=2026-11
 */
import { config } from 'dotenv';
config({ path: '.env.prod-backup' });

import { PrismaClient } from '@prisma/client';
import { quantidadeEValorDeCompra } from '../src/lib/nfe/bonificacao';
import * as fs from 'fs';
import * as path from 'path';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const STORE = 'uberaba';
const COMP = process.argv.find((a) => a.startsWith('--comp='))?.split('=')[1] || '2026-11';
const COMP_ANT = (() => {
  const [y, m] = COMP.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1, 1));
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
})();

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: number) =>
  `R$ ${v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

async function main() {
  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER, ativo: true },
    include: { estoqueInsumo: { select: { nome: true } } },
  });
  const ids = configs.map((c) => c.estoqueInsumoId);
  const [ini, fim, lancs] = await Promise.all([
    prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP_ANT, estoqueInsumoId: { in: ids } },
    }),
    prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP, estoqueInsumoId: { in: ids } },
    }),
    prisma.cmvLancamento.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP, estoqueInsumoId: { in: ids } },
      include: { nfeItem: { select: { cfop: true, descricao: true, fatorConversao: true, quantidade: true, quantidadeConvertida: true, custoUnitario: true, valorLiquido: true, valorBruto: true, nota: { select: { numero: true } } } } },
    }),
  ]);
  const iniBy = new Map(ini.map((s) => [s.estoqueInsumoId, s]));
  const fimBy = new Map(fim.map((s) => [s.estoqueInsumoId, s]));
  const lancBy = new Map<string, typeof lancs>();
  for (const l of lancs) {
    const a = lancBy.get(l.estoqueInsumoId) ?? [];
    a.push(l);
    lancBy.set(l.estoqueInsumoId, a);
  }

  type Impact = {
    nome: string;
    secao: string;
    fimQtd: number;
    fimCusto: number;
    media: number;
    deltaUnit: number;
    impactoFimValor: number;
    origem: string | null;
  };
  const impacts: Impact[] = [];
  let cmvAtual = 0;
  let cmvSeMedia = 0;

  for (const cfg of configs) {
    const id = cfg.estoqueInsumoId;
    const sIni = iniBy.get(id);
    const sFim = fimBy.get(id);
    const ls = lancBy.get(id) ?? [];
    let comprasQtd = 0,
      comprasValor = 0,
      trfEntQtd = 0,
      trfEntValor = 0,
      trfSaiValor = 0,
      despQtd = 0,
      despValor = 0;
    for (const l of ls) {
      const q = n(l.quantidade);
      const v = n(l.valorTotal);
      if (l.tipo === 'COMPRA_NFE' || l.tipo === 'COMPRA_MANUAL') {
        const c = quantidadeEValorDeCompra({
          quantidade: q,
          valor: v,
          cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
        });
        comprasQtd += c.quantidade;
        comprasValor += c.valor;
      } else if (l.tipo === 'TRANSFERENCIA_ENTRADA') {
        trfEntQtd += q;
        trfEntValor += v;
      } else if (l.tipo === 'TRANSFERENCIA_SAIDA') trfSaiValor += v;
      else if (l.tipo === 'DESPERDICIO') {
        despQtd += q;
        despValor += v;
      }
    }
    const iniQtd = n(sIni?.qtdFinal);
    const iniCusto = sIni?.custoMedio != null ? n(sIni.custoMedio) : null;
    const fimQtd = n(sFim?.qtdFinal);
    const fimCusto = sFim?.custoMedio != null ? n(sFim.custoMedio) : null;
    const entQ = iniQtd + comprasQtd + trfEntQtd;
    const entV = iniQtd * (iniCusto ?? 0) + comprasValor + trfEntValor;
    const media = entQ > 0 ? entV / entQ : fimCusto ?? iniCusto ?? 0;
    const iniV = iniQtd * (iniCusto ?? media);
    const fimVAtual = fimQtd * (fimCusto ?? media);
    const fimVMedia = fimQtd * media;
    const despV = despValor > 0 || despQtd === 0 ? despValor : despQtd * media;
    const cmvA = iniV + comprasValor + trfEntValor - trfSaiValor - despV - fimVAtual;
    const cmvM = iniV + comprasValor + trfEntValor - trfSaiValor - despV - fimVMedia;
    cmvAtual += cmvA;
    cmvSeMedia += cmvM;

    if (fimQtd > 0 && fimCusto != null && Math.abs(fimCusto - media) >= 0.05) {
      impacts.push({
        nome: cfg.estoqueInsumo.nome,
        secao: cfg.secao,
        fimQtd,
        fimCusto,
        media,
        deltaUnit: fimCusto - media,
        impactoFimValor: r2(fimVAtual - fimVMedia),
        origem: sFim?.custoOrigem ?? null,
      });
    }
  }

  impacts.sort((a, b) => Math.abs(b.impactoFimValor) - Math.abs(a.impactoFimValor));

  console.log(`Uberaba ${COMP} — impacto custo final (última compra) vs média ponderada\n`);
  console.log(`CMV total (value-flow com custo final gravado): ${fmt(r2(cmvAtual))}`);
  console.log(`CMV se final usasse média ponderada:            ${fmt(r2(cmvSeMedia))}`);
  console.log(`Diferença (atual − se-média):                   ${fmt(r2(cmvAtual - cmvSeMedia))}`);
  console.log(`(= estoque final sub/superavaliado; CMV sobe quando final fica barato)\n`);

  console.log(`Itens com |Δ unit|≥0,05 e estoque final>0: ${impacts.length}`);
  console.log(
    'nome'.padEnd(28) +
      'fimQtd'.padStart(8) +
      'fimCusto'.padStart(10) +
      'média'.padStart(10) +
      'Δunit'.padStart(9) +
      'Δ$fim'.padStart(10) +
      '  origem',
  );
  for (const i of impacts.slice(0, 35)) {
    console.log(
      i.nome.slice(0, 28).padEnd(28) +
        i.fimQtd.toFixed(3).padStart(8) +
        i.fimCusto.toFixed(4).padStart(10) +
        i.media.toFixed(4).padStart(10) +
        i.deltaUnit.toFixed(4).padStart(9) +
        fmt(i.impactoFimValor).padStart(10) +
        `  ${i.origem}`,
    );
  }

  // Detalhe Stella / Manjericão / Abacaxi
  for (const nome of ['ABACAXI', 'MANJERICÃO ITALIANO', 'CERVEJA STELLA ARTOIS LATA', 'MORANGO', 'RÚCULA']) {
    const cfg = configs.find((c) => c.estoqueInsumo.nome === nome);
    if (!cfg) continue;
    const ls = lancBy.get(cfg.estoqueInsumoId) ?? [];
    console.log(`\n── ${nome} lançamentos ──`);
    for (const l of ls) {
      const q = n(l.quantidade);
      const v = n(l.valorTotal);
      console.log(
        `  ${l.tipo} qtd=${q} val=${fmt(v)} unit=${q ? (v / q).toFixed(4) : '-'} NF=${l.nfeItem?.nota.numero ?? '-'} fator=${l.nfeItem?.fatorConversao ?? '-'} desc=${(l.nfeItem?.descricao ?? '').slice(0, 60)}`,
      );
    }
    const sFim = fimBy.get(cfg.estoqueInsumoId);
    const sIni = iniBy.get(cfg.estoqueInsumoId);
    console.log(
      `  ini=${sIni ? `${n(sIni.qtdFinal)}@${sIni.custoMedio}` : '-'} fim=${sFim ? `${n(sFim.qtdFinal)}@${sFim.custoMedio} (${sFim.custoOrigem})` : '-'}`,
    );
  }

  const out = {
    cmvAtual: r2(cmvAtual),
    cmvSeMedia: r2(cmvSeMedia),
    delta: r2(cmvAtual - cmvSeMedia),
    impacts: impacts.slice(0, 50),
  };
  fs.writeFileSync(
    path.join('scripts', `diag-uberaba-impacto-${COMP}.json`),
    JSON.stringify(out, null, 2),
  );
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
