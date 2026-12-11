import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';
import { compraTemFatorUnidadePendente } from '../src/lib/nfe/resolve-custo-medio';

const prisma = new PrismaClient();
const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const NOMES = ['AÇÚCAR', 'LOMBO', 'COSTELA', 'SAL', 'QUEIJO RICOTA'];

async function main() {
  for (const nome of NOMES) {
    const ins = await prisma.estoqueInsumo.findMany({
      where: { nome: { equals: nome, mode: 'insensitive' } },
      select: { id: true, nome: true },
    });
    for (const i of ins) {
      const lancs = await prisma.cmvLancamento.findMany({
        where: {
          userId: OWNER,
          storeSlug: 'uberaba',
          competencia: '2026-11',
          estoqueInsumoId: i.id,
          tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
        },
        select: {
          quantidade: true,
          valorTotal: true,
          tipo: true,
          nfeItem: {
            select: {
              descricao: true,
              fatorConversao: true,
              quantidade: true,
              quantidadeConvertida: true,
              unidadeComercial: true,
              unidadeConvertida: true,
              alertas: true,
              cfop: true,
            },
          },
        },
      });
      console.log('\n==', i.nome, 'compras', lancs.length);
      for (const l of lancs) {
        const pend = compraTemFatorUnidadePendente({
          quantidade: Number(l.quantidade),
          valor: Number(l.valorTotal),
          tipo: l.tipo,
          cfop: l.nfeItem?.cfop,
          alertas: l.nfeItem?.alertas,
          nfe: l.nfeItem
            ? {
                descricao: l.nfeItem.descricao,
                fatorConversao:
                  l.nfeItem.fatorConversao != null
                    ? Number(l.nfeItem.fatorConversao)
                    : null,
                quantidadeNota:
                  l.nfeItem.quantidade != null ? Number(l.nfeItem.quantidade) : null,
                quantidadeConvertida:
                  l.nfeItem.quantidadeConvertida != null
                    ? Number(l.nfeItem.quantidadeConvertida)
                    : null,
                unidadeComercial: l.nfeItem.unidadeComercial,
                unidadeConvertida: l.nfeItem.unidadeConvertida,
              }
            : null,
        });
        console.log({
          tipo: l.tipo,
          q: Number(l.quantidade),
          v: Number(l.valorTotal),
          desc: l.nfeItem?.descricao,
          fator: l.nfeItem?.fatorConversao && Number(l.nfeItem.fatorConversao),
          uCom: l.nfeItem?.unidadeComercial,
          pend,
          alertas: l.nfeItem?.alertas,
        });
      }
    }
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
