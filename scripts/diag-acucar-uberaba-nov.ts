/** Lista NFs de AÇÚCAR Uberaba 2026-11 (read-only). */
import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';
import { compraTemFatorUnidadePendente } from '../src/lib/nfe/resolve-custo-medio';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const prisma = new PrismaClient();

async function main() {
  const insumos = await prisma.estoqueInsumo.findMany({
    where: { nome: { equals: 'AÇÚCAR', mode: 'insensitive' } },
    select: { id: true, nome: true },
  });
  for (const i of insumos) {
    const lancs = await prisma.cmvLancamento.findMany({
      where: {
        userId: OWNER,
        storeSlug: 'uberaba',
        competencia: '2026-11',
        estoqueInsumoId: i.id,
        tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
      },
      select: {
        id: true,
        quantidade: true,
        valorTotal: true,
        tipo: true,
        data: true,
        nfeItem: {
          select: {
            id: true,
            descricao: true,
            cfop: true,
            fatorConversao: true,
            quantidade: true,
            quantidadeConvertida: true,
            unidadeComercial: true,
            unidadeConvertida: true,
            valorLiquido: true,
            alertas: true,
            nota: { select: { numero: true, dataEntrada: true, status: true } },
          },
        },
      },
      orderBy: { data: 'asc' },
    });
    console.log(`\n=== ${i.nome} (${i.id}) — ${lancs.length} compra(s) ===`);
    for (const l of lancs) {
      const nfe = l.nfeItem;
      const pend = compraTemFatorUnidadePendente({
        quantidade: Number(l.quantidade),
        valor: Number(l.valorTotal),
        tipo: l.tipo,
        cfop: nfe?.cfop,
        alertas: nfe?.alertas,
        nfe: nfe
          ? {
              descricao: nfe.descricao,
              fatorConversao: nfe.fatorConversao != null ? Number(nfe.fatorConversao) : null,
              quantidadeNota: nfe.quantidade != null ? Number(nfe.quantidade) : null,
              quantidadeConvertida:
                nfe.quantidadeConvertida != null ? Number(nfe.quantidadeConvertida) : null,
              unidadeComercial: nfe.unidadeComercial,
              unidadeConvertida: nfe.unidadeConvertida,
            }
          : null,
      });
      const unit =
        Number(l.quantidade) !== 0 ? Number(l.valorTotal) / Number(l.quantidade) : null;
      console.log(
        JSON.stringify(
          {
            nota: nfe?.nota?.numero ?? '(manual)',
            statusNota: nfe?.nota?.status,
            data: nfe?.nota?.dataEntrada ?? l.data,
            tipo: l.tipo,
            descricao: nfe?.descricao,
            uComercial: nfe?.unidadeComercial,
            uConvertida: nfe?.unidadeConvertida,
            fator: nfe?.fatorConversao != null ? Number(nfe.fatorConversao) : null,
            qtdNota: nfe?.quantidade != null ? Number(nfe.quantidade) : null,
            qtdConvertida: nfe?.quantidadeConvertida != null ? Number(nfe.quantidadeConvertida) : null,
            qtdLancamento: Number(l.quantidade),
            valor: Number(l.valorTotal),
            unitarioLanc: unit,
            fatorSuspeito: pend,
            nfeItemId: nfe?.id,
          },
          null,
          2,
        ),
      );
    }
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
