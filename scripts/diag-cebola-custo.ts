/** Read-only spotlight CEBOLA CROCANTE */
import { config } from 'dotenv';
config({ path: '.env' });

import { PrismaClient } from '@prisma/client';
import { quantidadeEValorDeCompra, ignorarNoCustoDoSaldo } from '../src/lib/nfe/bonificacao';
import { mediaPonderadaCompras } from '../src/lib/nfe/importar-saldo-custo-resolve';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const prisma = new PrismaClient();

async function main() {
  const insumos = await prisma.estoqueInsumo.findMany({
    where: { nome: { contains: 'CEBOLA CROCANTE', mode: 'insensitive' } },
    select: { id: true, nome: true },
  });
  console.log('insumos', insumos);

  for (const i of insumos) {
    const saldos = await prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, estoqueInsumoId: i.id },
      orderBy: [{ storeSlug: 'asc' }, { competencia: 'asc' }],
    });
    console.log('\n=== Saldos ===');
    for (const s of saldos) {
      console.log(
        `${s.storeSlug} ${s.competencia} qtd=${Number(s.qtdFinal)} custo=${s.custoMedio != null ? Number(s.custoMedio) : null} origem=${s.custoOrigem} | ${s.custoOrigemDetalhe}`,
      );
    }

    const lancs = await prisma.cmvLancamento.findMany({
      where: {
        userId: OWNER,
        estoqueInsumoId: i.id,
        tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
      },
      select: {
        storeSlug: true,
        competencia: true,
        quantidade: true,
        valorTotal: true,
        tipo: true,
        data: true,
        nfeItem: { select: { cfop: true, alertas: true } },
      },
      orderBy: [{ competencia: 'asc' }, { storeSlug: 'asc' }, { data: 'asc' }],
    });
    console.log('\n=== Compras ===');
    const byKey = new Map<string, Array<{ q: number; v: number }>>();
    for (const l of lancs) {
      if (
        l.tipo === 'COMPRA_NFE' &&
        l.nfeItem &&
        ignorarNoCustoDoSaldo({ cfop: l.nfeItem.cfop, alertas: l.nfeItem.alertas })
      ) {
        console.log(`IGN ${l.storeSlug} ${l.competencia}`);
        continue;
      }
      const c = quantidadeEValorDeCompra({
        quantidade: Number(l.quantidade),
        valor: Number(l.valorTotal),
        cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
      });
      const unit = c.quantidade ? c.valor / c.quantidade : null;
      console.log(
        `${l.storeSlug} ${l.competencia} ${l.tipo} q=${c.quantidade} v=${c.valor} unit=${unit}`,
      );
      const k = `${l.storeSlug}|${l.competencia}`;
      const arr = byKey.get(k) ?? [];
      arr.push({ q: c.quantidade, v: c.valor });
      byKey.set(k, arr);
    }
    console.log('\n=== Médias por loja×mês ===');
    for (const [k, partes] of [...byKey.entries()].sort()) {
      const m = mediaPonderadaCompras(partes.map((p) => ({ quantidade: p.q, valor: p.v })));
      console.log(k, m);
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
