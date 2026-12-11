/** Read-only: compras ÓLEO Uberaba nov/2026 vs custo saldo. */
import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';

async function main() {
  const insumo = await prisma.estoqueInsumo.findFirst({
    where: { userId: OWNER, nome: { equals: 'ÓLEO', mode: 'insensitive' } },
    select: { id: true, nome: true },
  });
  if (!insumo) {
    const alt = await prisma.estoqueInsumo.findMany({
      where: { userId: OWNER, nome: { contains: 'LEO', mode: 'insensitive' } },
      select: { id: true, nome: true },
      take: 20,
    });
    console.log('não achou ÓLEO; candidatos', alt);
    return;
  }
  console.log('insumo', insumo);

  const saldo = await prisma.cmvSaldoEstoque.findFirst({
    where: {
      userId: OWNER,
      storeSlug: 'uberaba',
      competencia: '2026-11',
      estoqueInsumoId: insumo.id,
    },
  });
  console.log('saldo', {
    qtd: saldo?.qtdFinal != null ? Number(saldo.qtdFinal) : null,
    custo: saldo?.custoMedio != null ? Number(saldo.custoMedio) : null,
    origem: saldo?.custoOrigem,
    detalhe: saldo?.custoOrigemDetalhe,
  });

  const lancs = await prisma.cmvLancamento.findMany({
    where: {
      userId: OWNER,
      storeSlug: 'uberaba',
      competencia: '2026-11',
      estoqueInsumoId: insumo.id,
      tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
    },
    select: {
      tipo: true,
      quantidade: true,
      valorTotal: true,
      nfeItem: {
        select: {
          descricao: true,
          unidadeComercial: true,
          unidadeConvertida: true,
          quantidade: true,
          quantidadeConvertida: true,
          fatorConversao: true,
          valorLiquido: true,
          nota: { select: { numero: true } },
        },
      },
    },
  });

  let q = 0;
  let v = 0;
  for (const l of lancs) {
    const qq = Number(l.quantidade);
    const vv = Number(l.valorTotal);
    q += qq;
    v += vv;
    const n = l.nfeItem;
    console.log({
      tipo: l.tipo,
      nf: n?.nota?.numero,
      desc: n?.descricao,
      und: n?.unidadeComercial,
      undConv: n?.unidadeConvertida,
      qNota: n?.quantidade != null ? Number(n.quantidade) : null,
      qConv: n?.quantidadeConvertida != null ? Number(n.quantidadeConvertida) : null,
      fator: n?.fatorConversao != null ? Number(n.fatorConversao) : null,
      qLanc: qq,
      valor: vv,
      unit: qq > 0 ? vv / qq : null,
    });
  }
  console.log('média', q > 0 ? v / q : null, 'qTotal', q, 'vTotal', v);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
