/**
 * Adiciona MEDIA_MES_LOJA / MEDIA_MES_GRUPO ao enum CmvCustoOrigem.
 * npx tsx --env-file=.env.prod-backup scripts/add-media-mes-enum.ts --execute --confirm-prod
 */
import { config } from 'dotenv';
config({ path: '.env.local' });
config({ path: '.env' });

import { PrismaClient } from '@prisma/client';

const EXECUTE = process.argv.includes('--execute');
const CONFIRM_PROD = process.argv.includes('--confirm-prod');
const PRODUCTION_DATABASE_HOSTS = [
  'ep-odd-sunset-ac2loti5-pooler.sa-east-1.aws.neon.tech',
  'ep-odd-sunset-ac2loti5.sa-east-1.aws.neon.tech',
];

const prisma = new PrismaClient();

async function main() {
  const host = new URL(process.env.DATABASE_URL!).hostname;
  console.log('host', host, 'execute', EXECUTE);
  if (PRODUCTION_DATABASE_HOSTS.includes(host) && EXECUTE && !CONFIRM_PROD) {
    throw new Error('Passe --confirm-prod para produção');
  }

  const rows = await prisma.$queryRawUnsafe<Array<{ typname: string; enumlabel: string }>>(
    `SELECT t.typname, e.enumlabel
     FROM pg_type t
     JOIN pg_enum e ON e.enumtypid = t.oid
     WHERE t.typname ILIKE '%cmvcustoorigem%'
     ORDER BY e.enumsortorder`,
  );
  console.log('enum atual:', rows);

  const labels = new Set(rows.map((r) => r.enumlabel));
  const typname = rows[0]?.typname;
  if (!typname) throw new Error('Enum CmvCustoOrigem não encontrado');

  for (const v of ['MEDIA_MES_LOJA', 'MEDIA_MES_GRUPO']) {
    if (labels.has(v)) {
      console.log(`já existe: ${v}`);
      continue;
    }
    const sql = `ALTER TYPE "${typname}" ADD VALUE IF NOT EXISTS '${v}'`;
    console.log(sql);
    if (EXECUTE) {
      await prisma.$executeRawUnsafe(sql);
      console.log('ok', v);
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
