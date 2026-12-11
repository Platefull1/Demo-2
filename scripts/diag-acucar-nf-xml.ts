/** Read-only: extrai qCom/uCom do raw da NF 1771905 (açúcar Uberaba). */
import { config } from 'dotenv';
config({ path: '.env' });
import { PrismaClient } from '@prisma/client';
import { writeFileSync } from 'node:fs';

const prisma = new PrismaClient();
const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';

async function main() {
  const nota = await prisma.nfeNota.findFirst({
    where: {
      userId: OWNER,
      storeSlug: 'uberaba',
      competencia: '2026-11',
      numero: '1771905',
    },
    select: {
      id: true,
      numero: true,
      chaveAcesso: true,
      rawReport: true,
      rawDetalhe: true,
      itens: {
        where: { descricao: { contains: 'ACUCAR', mode: 'insensitive' } },
        select: {
          id: true,
          descricao: true,
          unidadeComercial: true,
          quantidade: true,
          quantidadeConvertida: true,
          fatorConversao: true,
          valorLiquido: true,
          valorBruto: true,
        },
      },
    },
  });
  if (!nota) {
    console.log('Nota 1771905 não encontrada');
    return;
  }
  console.log('nota', nota.numero, nota.chaveAcesso);
  console.log('itens platefull', JSON.stringify(nota.itens, null, 2));

  const detalhe = nota.rawDetalhe as Record<string, unknown> | null;
  const report = nota.rawReport as Record<string, unknown> | null;

  writeFileSync(
    'tmp/diag-acucar-1771905-rawDetalhe.json',
    JSON.stringify(detalhe, null, 2),
  );
  writeFileSync(
    'tmp/diag-acucar-1771905-rawReport.json',
    JSON.stringify(report, null, 2),
  );

  const items =
    (detalhe as any)?.items ??
    (detalhe as any)?.detalhe?.items ??
    (report as any)?.items ??
    [];
  console.log('\nnItems', Array.isArray(items) ? items.length : typeof items);
  if (Array.isArray(items)) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const blob = JSON.stringify(it).toUpperCase();
      const isSugar =
        blob.includes('ACUCAR') ||
        blob.includes('AÇUCAR') ||
        String(it?.xml_ncm || it?.ncm || '').includes('170199');
      if (!isSugar && i !== 1) continue;
      console.log(`\n=== item[${i}] keys ===`, Object.keys(it || {}));
      console.log(JSON.stringify(it, null, 2).slice(0, 5000));
    }
  }

  // Procura em toda a árvore por nomes típicos de XML NF-e
  const flat: string[] = [];
  function dump(obj: unknown, p = '') {
    if (obj == null) return;
    if (typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach((v, i) => dump(v, `${p}[${i}]`));
      return;
    }
    for (const [k, v] of Object.entries(obj as object)) {
      if (
        /q_?com|u_?com|xml_q|xml_u|quantidade|unidade|unit|quantity|uCom|qCom|uTrib|qTrib/i.test(
          k,
        )
      ) {
        flat.push(`${p}.${k} = ${JSON.stringify(v)}`);
      }
      if (typeof v === 'object') dump(v, `${p}.${k}`);
    }
  }
  dump(detalhe, 'detalhe');
  dump(report, 'report');
  console.log('\n=== campos qCom/uCom/unidade/qty ===');
  console.log(flat.join('\n') || '(nenhum)');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
