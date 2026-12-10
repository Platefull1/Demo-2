import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const prisma = new PrismaClient();

async function main() {
  const nomes = await prisma.estoqueInsumo.findMany({
    where: { nome: { contains: 'STELLA ARTOIS LATA', mode: 'insensitive' } },
    select: { id: true, nome: true },
  });
  for (const i of nomes) {
    const lancs = await prisma.cmvLancamento.findMany({
      where: {
        userId: OWNER,
        estoqueInsumoId: i.id,
        competencia: '2026-11',
        tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
      },
      select: {
        storeSlug: true,
        quantidade: true,
        valorTotal: true,
        tipo: true,
        nfeItem: {
          select: {
            descricao: true,
            quantidade: true,
            quantidadeConvertida: true,
            fatorConversao: true,
            unidadeComercial: true,
            unidadeConvertida: true,
          },
        },
      },
    });
    for (const l of lancs) {
      const q = Number(l.quantidade);
      const v = Number(l.valorTotal);
      console.log({
        produto: i.nome,
        store: l.storeSlug,
        tipo: l.tipo,
        qLan: q,
        v,
        unit: q ? v / q : null,
        nfe: l.nfeItem,
      });
    }
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
