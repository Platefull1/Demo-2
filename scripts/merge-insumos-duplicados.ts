/**
 * Unifica insumos duplicados no Estoque / CMV Real (todas as lojas).
 *
 * Pares:
 *   CREME DE MORANGO      → RECHEIO DE MORANGO
 *   CARNE BOV DESFIADA    → COSTELA
 *   SPRITE ZERO 2L        → SPRITE 2 LITROS ZERO
 *
 * Por loja: saldos/lançamentos/transferências de uma loja nunca misturam com outra.
 * Quando origem e destino já existem no mesmo (loja, competência), soma quantidades
 * (custo médio ponderado) e remove o registro da origem.
 *
 * Uso:
 *   npx tsx --env-file=.env.prod-backup scripts/merge-insumos-duplicados.ts
 *   npx tsx --env-file=.env.prod-backup scripts/merge-insumos-duplicados.ts --execute --confirm-prod
 *
 * Quando origem e destino já têm a mesma qtd no mesmo (loja, competência),
 * NÃO soma (evita dobrar estoque de item duplicado). Soma só se as qtds diferem.
 */

import { config } from 'dotenv';
config({ path: '.env.local' });
config({ path: '.env' });

import { Prisma, PrismaClient } from '@prisma/client';
import { normalizarNomeInsumo } from '../src/lib/estoque-nome';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const EXECUTE = process.argv.includes('--execute');
const CONFIRM_PROD = process.argv.includes('--confirm-prod');
const ONLY_ARG = process.argv.find((a) => a.startsWith('--only='));
const ONLY = ONLY_ARG ? ONLY_ARG.slice('--only='.length).toLowerCase() : null;

const PRODUCTION_DATABASE_HOSTS = [
  'ep-odd-sunset-ac2loti5-pooler.sa-east-1.aws.neon.tech',
  'ep-odd-sunset-ac2loti5.sa-east-1.aws.neon.tech',
  process.env.PRODUCTION_DATABASE_HOST,
].filter(Boolean) as string[];

type MergePair = {
  label: string;
  fromNames: string[];
  toNames: string[];
  preferredToSlug?: string;
};

const PAIRS: MergePair[] = [
  {
    label: 'Creme de morango → Recheio de morango',
    fromNames: ['CREME DE MORANGO', 'CREME MORANGO'],
    toNames: ['RECHEIO DE MORANGO', 'RECHEIO MORANGO'],
  },
  {
    label: 'CARNE BOV DESFIADA → Costela',
    fromNames: ['CARNE BOV DESFIADA', 'CARNE BOVINA DESFIADA', 'CARNE BOV. DESFIADA'],
    toNames: ['COSTELA'],
    preferredToSlug: 'costela',
  },
  {
    label: 'SPRITE ZERO 2L → SPRITE 2 LITROS ZERO',
    fromNames: ['SPRITE ZERO 2L', 'SPRITE ZERO 2 LITROS'],
    toNames: ['SPRITE 2 LITROS ZERO', 'SPRITE 2L ZERO'],
  },
];

const prisma = new PrismaClient();

function databaseHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    throw new Error('DATABASE_URL inválida');
  }
}

function n(v: Prisma.Decimal | number | null | undefined): number {
  if (v == null) return 0;
  return typeof v === 'number' ? v : Number(v);
}

function dec(v: number): Prisma.Decimal {
  return new Prisma.Decimal(v.toFixed(8));
}

function matchesAny(nome: string, patterns: string[]): boolean {
  const norm = normalizarNomeInsumo(nome);
  return patterns.some((p) => normalizarNomeInsumo(p) === norm);
}

type InsumoRow = {
  id: string;
  userId: string;
  insumoId: string;
  nome: string;
  unidade: string;
};

async function resolveTenantUserIds(): Promise<string[]> {
  const members = await prisma.rhTeamMember.findMany({
    where: { tenantUserId: OWNER, isActive: true, stackUserId: { not: null } },
    select: { stackUserId: true },
  });
  const ids = new Set<string>([OWNER]);
  if (members.length > 0) {
    const memberUsers = await prisma.user.findMany({
      where: {
        stackUserId: { in: members.map((m) => m.stackUserId!).filter(Boolean) },
      },
      select: { id: true },
    });
    for (const u of memberUsers) ids.add(u.id);
  }
  // Contas históricas com insumos/NF-e no grupo (ex.: API key loja)
  const extras = await prisma.estoqueInsumo.findMany({
    where: {
      OR: [
        { nome: { contains: 'MORANGO', mode: 'insensitive' } },
        { nome: { contains: 'COSTELA', mode: 'insensitive' } },
        { nome: { contains: 'DESFIAD', mode: 'insensitive' } },
        { nome: { contains: 'SPRITE', mode: 'insensitive' } },
      ],
    },
    select: { userId: true },
    distinct: ['userId'],
  });
  for (const e of extras) ids.add(e.userId);
  return [...ids];
}

async function findInsumos(
  userIds: string[],
  names: string[],
  preferredSlug?: string,
): Promise<InsumoRow[]> {
  const all = await prisma.estoqueInsumo.findMany({
    where: { userId: { in: userIds } },
    select: { id: true, userId: true, insumoId: true, nome: true, unidade: true },
  });
  let hit = all.filter((i) => matchesAny(i.nome, names));
  if (preferredSlug) {
    const bySlug = all.filter((i) => i.insumoId === preferredSlug);
    for (const b of bySlug) {
      if (!hit.some((h) => h.id === b.id)) hit.push(b);
    }
  }
  return hit;
}

function pickTarget(targets: InsumoRow[], preferredSlug?: string): InsumoRow | null {
  if (targets.length === 0) return null;
  if (preferredSlug) {
    const bySlugOwner = targets.find((t) => t.insumoId === preferredSlug && t.userId === OWNER);
    if (bySlugOwner) return bySlugOwner;
    const bySlug = targets.find((t) => t.insumoId === preferredSlug);
    if (bySlug) return bySlug;
  }
  const owner = targets.find((t) => t.userId === OWNER);
  if (owner) return owner;
  return targets[0]!;
}

async function mergeSaldos(fromIds: string[], toId: string): Promise<{ moved: number; merged: number }> {
  let moved = 0;
  let merged = 0;
  const saldos = await prisma.cmvSaldoEstoque.findMany({
    where: { estoqueInsumoId: { in: fromIds } },
  });

  for (const s of saldos) {
    const existing = await prisma.cmvSaldoEstoque.findUnique({
      where: {
        userId_storeSlug_competencia_estoqueInsumoId: {
          userId: s.userId,
          storeSlug: s.storeSlug,
          competencia: s.competencia,
          estoqueInsumoId: toId,
        },
      },
    });

    if (!existing) {
      if (EXECUTE) {
        await prisma.cmvSaldoEstoque.update({
          where: { id: s.id },
          data: { estoqueInsumoId: toId },
        });
      }
      moved++;
      continue;
    }

    const qFrom = n(s.qtdFinal);
    const qTo = n(existing.qtdFinal);
    const sameQty = Math.abs(qFrom - qTo) < 0.0001;
    // Mesma qtd = duplicata do mesmo físico → mantém destino, não soma.
    const qFinal = sameQty ? qTo : qFrom + qTo;
    const cFrom = s.custoMedio != null ? n(s.custoMedio) : null;
    const cTo = existing.custoMedio != null ? n(existing.custoMedio) : null;
    let custoMedio: number | null = cTo ?? cFrom;
    let custoOrigem = existing.custoOrigem;
    let custoOrigemDetalhe = existing.custoOrigemDetalhe;

    if (!sameQty && qFinal > 0 && (cFrom != null || cTo != null)) {
      const wFrom = cFrom != null ? qFrom * cFrom : 0;
      const wTo = cTo != null ? qTo * cTo : 0;
      const wQ = (cFrom != null ? qFrom : 0) + (cTo != null ? qTo : 0);
      custoMedio = wQ > 0 ? (wFrom + wTo) / wQ : (cTo ?? cFrom);
    }
    if (cTo == null && cFrom != null) {
      custoOrigem = s.custoOrigem;
      custoOrigemDetalhe = s.custoOrigemDetalhe;
    } else if (!sameQty && cFrom != null && cTo != null && Math.abs(qFrom) >= Math.abs(qTo)) {
      custoOrigem = s.custoOrigem;
      custoOrigemDetalhe = s.custoOrigemDetalhe
        ? `${s.custoOrigemDetalhe} (+merge)`
        : existing.custoOrigemDetalhe;
    }

    console.log(
      `    saldo MERGE ${s.storeSlug}/${s.competencia}: ` +
        (sameQty
          ? `qtd iguais (${qTo}) → mantém destino (sem dobrar)`
          : `${qTo} + ${qFrom} = ${qFinal}`) +
        (custoMedio != null ? ` custo=${custoMedio.toFixed(4)}` : ''),
    );

    if (EXECUTE) {
      await prisma.cmvSaldoEstoque.update({
        where: { id: existing.id },
        data: {
          qtdFinal: dec(qFinal),
          custoMedio: custoMedio != null ? dec(custoMedio) : null,
          custoOrigem,
          custoOrigemDetalhe,
        },
      });
      await prisma.cmvSaldoEstoque.delete({ where: { id: s.id } });
    }
    merged++;
  }

  return { moved, merged };
}

async function remapeiaSimples(
  table: 'lancamentos' | 'nfeItens' | 'mapeamentos' | 'sugestoes' | 'transf',
  fromIds: string[],
  toId: string,
): Promise<number> {
  if (table === 'lancamentos') {
    const count = await prisma.cmvLancamento.count({ where: { estoqueInsumoId: { in: fromIds } } });
    if (EXECUTE && count > 0) {
      await prisma.cmvLancamento.updateMany({
        where: { estoqueInsumoId: { in: fromIds } },
        data: { estoqueInsumoId: toId },
      });
    }
    return count;
  }
  if (table === 'nfeItens') {
    const count = await prisma.nfeItem.count({ where: { estoqueInsumoId: { in: fromIds } } });
    if (EXECUTE && count > 0) {
      await prisma.nfeItem.updateMany({
        where: { estoqueInsumoId: { in: fromIds } },
        data: { estoqueInsumoId: toId },
      });
    }
    return count;
  }
  if (table === 'sugestoes') {
    const count = await prisma.nfeItem.count({ where: { sugestaoInsumoId: { in: fromIds } } });
    if (EXECUTE && count > 0) {
      await prisma.nfeItem.updateMany({
        where: { sugestaoInsumoId: { in: fromIds } },
        data: { sugestaoInsumoId: toId },
      });
    }
    return count;
  }
  if (table === 'mapeamentos') {
    const maps = await prisma.nfeMapeamento.findMany({
      where: { estoqueInsumoId: { in: fromIds } },
    });
    let ok = 0;
    for (const m of maps) {
      if (!EXECUTE) {
        ok++;
        continue;
      }
      // Pode haver mapeamento idêntico já apontando para o destino
      const conflict = await prisma.nfeMapeamento.findFirst({
        where: {
          userId: m.userId,
          fornecedorId: m.fornecedorId,
          chave: m.chave,
          NOT: { id: m.id },
        },
      });
      if (conflict) {
        await prisma.nfeItem.updateMany({
          where: { mapeamentoId: m.id },
          data: { mapeamentoId: conflict.id, estoqueInsumoId: toId },
        });
        await prisma.nfeMapeamento.delete({ where: { id: m.id } });
      } else {
        await prisma.nfeMapeamento.update({
          where: { id: m.id },
          data: { estoqueInsumoId: toId },
        });
      }
      ok++;
    }
    return ok;
  }
  // transferências — unique(ladoId, estoqueInsumoId)
  const itens = await prisma.cmvTransferenciaItem.findMany({
    where: { estoqueInsumoId: { in: fromIds } },
  });
  let count = 0;
  for (const it of itens) {
    const existing = await prisma.cmvTransferenciaItem.findUnique({
      where: {
        ladoId_estoqueInsumoId: { ladoId: it.ladoId, estoqueInsumoId: toId },
      },
    });
    if (!existing) {
      if (EXECUTE) {
        await prisma.cmvTransferenciaItem.update({
          where: { id: it.id },
          data: { estoqueInsumoId: toId },
        });
      }
      count++;
      continue;
    }
    const qEx = n(existing.quantidade);
    const qIt = n(it.quantidade);
    const sameQty = Math.abs(qEx - qIt) < 0.0001;
    const qSum = sameQty ? qEx : qEx + qIt;
    const vEx = n(existing.valorTotal);
    const vIt = n(it.valorTotal);
    const vSum = sameQty ? (vEx || vIt) : vEx + vIt;
    const custo =
      qSum > 0 && vSum !== 0 ? vSum / qSum : existing.custoUnitario != null ? n(existing.custoUnitario) : null;
    console.log(
      `    transf MERGE lado=${it.ladoId.slice(-6)}: ` +
        (sameQty ? `qtd iguais (${qEx}) → sem dobrar` : `qtd ${qEx}+${qIt}=${qSum}`),
    );
    if (EXECUTE) {
      await prisma.cmvTransferenciaItem.update({
        where: { id: existing.id },
        data: {
          quantidade: dec(qSum),
          valorTotal: dec(vSum),
          custoUnitario: custo != null ? dec(custo) : null,
        },
      });
      // Lançamento ligado ao item origem, se houver
      await prisma.cmvLancamento.updateMany({
        where: { transferenciaItemId: it.id },
        data: { estoqueInsumoId: toId, transferenciaItemId: existing.id },
      });
      await prisma.cmvTransferenciaItem.delete({ where: { id: it.id } });
    }
    count++;
  }
  return count;
}

async function mergeContagens(
  fromSlugs: string[],
  toSlug: string,
  toNome: string,
  userIds: string[],
): Promise<number> {
  const contagens = await prisma.estoqueContagem.findMany({
    where: { userId: { in: userIds } },
    select: { id: true, lojaNome: true, sessoes: true },
  });
  let touched = 0;
  const fromSet = new Set(fromSlugs);

  for (const c of contagens) {
    const cats = Array.isArray(c.sessoes) ? (c.sessoes as any[]) : [];
    let changed = false;

    for (const cat of cats) {
      if (!Array.isArray(cat?.itens)) continue;
      const itens = cat.itens as any[];
      const fromItems = itens.filter((i) => fromSet.has(String(i?.insumoId ?? '')));
      if (fromItems.length === 0) continue;

      let toItem = itens.find((i) => String(i?.insumoId ?? '') === toSlug);
      let sumQtd = 0;
      let hadNullOnly = true;
      for (const fi of fromItems) {
        if (fi.quantidadeContada != null) {
          hadNullOnly = false;
          sumQtd += Number(fi.quantidadeContada) || 0;
        }
      }

      if (!toItem) {
        // Reaproveita o primeiro item origem como destino
        const first = fromItems[0];
        first.insumoId = toSlug;
        first.nome = toNome;
        if (!hadNullOnly) first.quantidadeContada = sumQtd;
        toItem = first;
        // remove demais origens
        cat.itens = itens.filter((i) => !fromSet.has(String(i?.insumoId ?? '')) || i === first);
        changed = true;
      } else {
        if (!hadNullOnly) {
          if (toItem.quantidadeContada == null) {
            toItem.quantidadeContada = sumQtd;
          } else {
            const base = Number(toItem.quantidadeContada) || 0;
            // Qtds iguais = mesma contagem duplicada → não dobra
            if (Math.abs(base - sumQtd) < 0.0001) {
              toItem.quantidadeContada = base;
            } else {
              toItem.quantidadeContada = base + sumQtd;
            }
          }
        }
        toItem.nome = toNome;
        cat.itens = itens.filter((i) => !fromSet.has(String(i?.insumoId ?? '')));
        changed = true;
      }
    }

    if (changed) {
      touched++;
      console.log(`    contagem ${c.id.slice(-8)} loja=${c.lojaNome ?? '?'} → merge slugs`);
      if (EXECUTE) {
        await prisma.estoqueContagem.update({
          where: { id: c.id },
          data: { sessoes: cats },
        });
      }
    }
  }
  return touched;
}

async function mergeProdutoOrdem(fromSlugs: string[], toSlug: string, userIds: string[]): Promise<number> {
  const rows = await prisma.estoqueProdutoOrdem.findMany({
    where: { userId: { in: userIds } },
  });
  let touched = 0;
  const fromSet = new Set(fromSlugs);
  for (const row of rows) {
    const ordem = Array.isArray(row.ordem) ? (row.ordem as string[]) : [];
    if (!ordem.some((id) => fromSet.has(id))) continue;
    const next: string[] = [];
    let hasTo = ordem.includes(toSlug);
    for (const id of ordem) {
      if (fromSet.has(id)) {
        if (!hasTo) {
          next.push(toSlug);
          hasTo = true;
        }
        continue;
      }
      next.push(id);
    }
    touched++;
    if (EXECUTE) {
      await prisma.estoqueProdutoOrdem.update({
        where: { id: row.id },
        data: { ordem: next },
      });
    }
  }
  return touched;
}

async function mergeProdutoConfigs(fromSlugs: string[], toSlug: string, userIds: string[]): Promise<number> {
  const fromConfigs = await prisma.estoqueProdutoConfig.findMany({
    where: { userId: { in: userIds }, produtoId: { in: fromSlugs } },
  });
  let nChanged = 0;
  for (const cfg of fromConfigs) {
    const existing = await prisma.estoqueProdutoConfig.findUnique({
      where: { userId_produtoId: { userId: cfg.userId, produtoId: toSlug } },
    });
    if (!existing) {
      if (EXECUTE) {
        await prisma.estoqueProdutoConfig.update({
          where: { id: cfg.id },
          data: { produtoId: toSlug },
        });
      }
      nChanged++;
      continue;
    }
    // Preferir destino; se destino sem mínimo e origem tem, copia
    if (EXECUTE) {
      await prisma.estoqueProdutoConfig.update({
        where: { id: existing.id },
        data: {
          estoqueMinimo: existing.estoqueMinimo ?? cfg.estoqueMinimo,
          kgPorUnidade: existing.kgPorUnidade ?? cfg.kgPorUnidade,
          ativo: existing.ativo || cfg.ativo,
        },
      });
      await prisma.estoqueProdutoConfig.delete({ where: { id: cfg.id } });
    }
    nChanged++;
  }
  return nChanged;
}

async function mergeCmvConfigs(fromIds: string[], toId: string, userIds: string[]): Promise<number> {
  const fromCfgs = await prisma.cmvRealInsumoConfig.findMany({
    where: { estoqueInsumoId: { in: fromIds }, userId: { in: userIds } },
  });
  let nChanged = 0;
  for (const cfg of fromCfgs) {
    const existing = await prisma.cmvRealInsumoConfig.findUnique({
      where: {
        userId_estoqueInsumoId: { userId: cfg.userId, estoqueInsumoId: toId },
      },
    });
    if (!existing) {
      if (EXECUTE) {
        await prisma.cmvRealInsumoConfig.update({
          where: { id: cfg.id },
          data: { estoqueInsumoId: toId },
        });
      }
      nChanged++;
      continue;
    }
    if (EXECUTE) {
      await prisma.cmvRealInsumoConfig.update({
        where: { id: existing.id },
        data: { ativo: existing.ativo || cfg.ativo },
      });
      await prisma.cmvRealInsumoConfig.delete({ where: { id: cfg.id } });
    }
    nChanged++;
  }
  return nChanged;
}

async function mergePair(pair: MergePair, userIds: string[]) {
  console.log('\n' + '═'.repeat(72));
  console.log(` ${pair.label}`);
  console.log('═'.repeat(72));

  const sources = await findInsumos(userIds, pair.fromNames);
  const targets = await findInsumos(userIds, pair.toNames, pair.preferredToSlug);
  const target = pickTarget(targets, pair.preferredToSlug);

  console.log('  ORIGEM:');
  if (sources.length === 0) console.log('    (nenhum)');
  for (const s of sources) {
    console.log(`    ${s.nome} | slug=${s.insumoId} | id=${s.id} | user=...${s.userId.slice(-6)}`);
  }
  console.log('  DESTINO:');
  if (!target) console.log('    (nenhum — ABORTAR este par)');
  else {
    for (const t of targets) {
      const mark = t.id === target.id ? '← KEEP' : '(cópia extra)';
      console.log(`    ${t.nome} | slug=${t.insumoId} | id=${t.id} | user=...${t.userId.slice(-6)} ${mark}`);
    }
  }

  if (!target) {
    console.log('  ⚠ Destino não encontrado; pulando.');
    return;
  }
  if (sources.length === 0) {
    console.log('  ✓ Nada a unificar (origem já inexistente).');
    return;
  }

  // Evitar merge se origem === destino
  const fromIds = sources.map((s) => s.id).filter((id) => id !== target.id);
  const fromSlugs = [...new Set(sources.map((s) => s.insumoId).filter((s) => s !== target.insumoId))];
  if (fromIds.length === 0) {
    console.log('  ✓ Origem e destino já são o mesmo registro.');
    return;
  }

  // Preview por loja
  const saldosPreview = await prisma.cmvSaldoEstoque.groupBy({
    by: ['storeSlug', 'competencia', 'estoqueInsumoId'],
    where: { estoqueInsumoId: { in: [...fromIds, target.id] } },
    _sum: { qtdFinal: true },
    _count: true,
  });
  console.log('  Saldos (preview):');
  for (const s of saldosPreview.sort((a, b) =>
    `${a.storeSlug}|${a.competencia}`.localeCompare(`${b.storeSlug}|${b.competencia}`),
  )) {
    const tag = fromIds.includes(s.estoqueInsumoId) ? 'FROM' : 'TO';
    console.log(
      `    [${tag}] ${s.storeSlug}/${s.competencia} qtd=${n(s._sum.qtdFinal)} (n=${s._count})`,
    );
  }

  const saldos = await mergeSaldos(fromIds, target.id);
  const lancs = await remapeiaSimples('lancamentos', fromIds, target.id);
  const nfe = await remapeiaSimples('nfeItens', fromIds, target.id);
  const sug = await remapeiaSimples('sugestoes', fromIds, target.id);
  const maps = await remapeiaSimples('mapeamentos', fromIds, target.id);
  const transf = await remapeiaSimples('transf', fromIds, target.id);
  const contagens = await mergeContagens(fromSlugs, target.insumoId, target.nome, userIds);
  const ordens = await mergeProdutoOrdem(fromSlugs, target.insumoId, userIds);
  const prodCfg = await mergeProdutoConfigs(fromSlugs, target.insumoId, userIds);
  const cmvCfg = await mergeCmvConfigs(fromIds, target.id, userIds);

  console.log('  Resumo:');
  console.log(`    saldos moved=${saldos.moved} merged=${saldos.merged}`);
  console.log(`    lançamentos=${lancs} nfeItens=${nfe} sugestões=${sug} mapeamentos=${maps}`);
  console.log(`    transfItens=${transf} contagens=${contagens} ordens=${ordens}`);
  console.log(`    estoqueCfg=${prodCfg} cmvCfg=${cmvCfg}`);

  // Remover cópias extras do destino (mesmo nome/slug em outros userIds) — não
  // apagar o KEEP. Apagar apenas ORIGENS.
  if (EXECUTE) {
    await prisma.estoqueInsumo.deleteMany({ where: { id: { in: fromIds } } });
    console.log(`    ✓ insumos origem removidos: ${fromIds.length}`);
  } else {
    console.log(`    (dry-run) removeria ${fromIds.length} insumo(s) origem`);
  }
}

async function verify(userIds: string[]) {
  console.log('\n' + '═'.repeat(72));
  console.log(' VERIFICAÇÃO PÓS-MERGE');
  console.log('═'.repeat(72));
  const leftover = await prisma.estoqueInsumo.findMany({
    where: {
      userId: { in: userIds },
      OR: [
        { nome: { contains: 'CREME DE MORANGO', mode: 'insensitive' } },
        { nome: { equals: 'CREME MORANGO', mode: 'insensitive' } },
        { nome: { contains: 'CARNE BOV DESFIADA', mode: 'insensitive' } },
        { nome: { contains: 'CARNE BOVINA DESFIADA', mode: 'insensitive' } },
        { nome: { equals: 'SPRITE ZERO 2L', mode: 'insensitive' } },
        { nome: { equals: 'SPRITE ZERO 2 LITROS', mode: 'insensitive' } },
      ],
    },
    select: { id: true, nome: true, insumoId: true, userId: true },
  });
  if (leftover.length === 0) {
    console.log('  ✓ Nenhum produto origem restante no catálogo.');
  } else {
    console.log('  ⚠ Ainda existem produtos origem:');
    for (const l of leftover) {
      console.log(`    ${l.nome} slug=${l.insumoId} id=${l.id}`);
    }
  }

  const keep = await prisma.estoqueInsumo.findMany({
    where: {
      userId: { in: userIds },
      OR: [
        { nome: { contains: 'RECHEIO DE MORANGO', mode: 'insensitive' } },
        { nome: { equals: 'COSTELA', mode: 'insensitive' } },
        { insumoId: 'costela' },
        { nome: { equals: 'SPRITE 2 LITROS ZERO', mode: 'insensitive' } },
        { nome: { contains: 'SPRITE 2 LITROS ZERO', mode: 'insensitive' } },
      ],
    },
    select: { id: true, nome: true, insumoId: true },
  });
  console.log('  Destinos presentes:');
  for (const k of keep) {
    const [saldos, lancs] = await Promise.all([
      prisma.cmvSaldoEstoque.groupBy({
        by: ['storeSlug'],
        where: { estoqueInsumoId: k.id },
        _sum: { qtdFinal: true },
        _count: true,
      }),
      prisma.cmvLancamento.groupBy({
        by: ['storeSlug'],
        where: { estoqueInsumoId: k.id },
        _count: true,
        _sum: { quantidade: true },
      }),
    ]);
    console.log(`    ${k.nome} (${k.insumoId})`);
    for (const s of saldos) {
      console.log(`      saldo ${s.storeSlug}: n=${s._count} qtdSum=${n(s._sum.qtdFinal)}`);
    }
    for (const l of lancs) {
      console.log(`      lanç ${l.storeSlug}: n=${l._count} qtdSum=${n(l._sum.quantidade)}`);
    }
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL ausente. Use --env-file=.env ou exporte a variável.');
    process.exit(1);
  }
  const host = databaseHost(url);
  console.log(`DATABASE_URL host: ${host}`);
  console.log(`Modo: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN'}`);

  if (PRODUCTION_DATABASE_HOSTS.includes(host) && EXECUTE && !CONFIRM_PROD) {
    console.error(
      '\nABORTADO: host de PRODUÇÃO. Rode com --execute --confirm-prod após validar dry-run.\n',
    );
    process.exit(1);
  }
  if (PRODUCTION_DATABASE_HOSTS.includes(host) && EXECUTE && CONFIRM_PROD) {
    console.warn('AVISO: escrevendo no banco de PRODUÇÃO.');
  }

  const userIds = await resolveTenantUserIds();
  console.log(`Tenant users: ${userIds.length} (owner ...${OWNER.slice(-6)})`);

  const pairs = ONLY
    ? PAIRS.filter((p) => p.label.toLowerCase().includes(ONLY) || p.fromNames.some((n) => n.toLowerCase().includes(ONLY)))
    : PAIRS;
  if (ONLY && pairs.length === 0) {
    console.error(`Nenhum par bate com --only=${ONLY}`);
    process.exit(1);
  }

  for (const pair of pairs) {
    await mergePair(pair, userIds);
  }

  await verify(userIds);

  if (!EXECUTE) {
    console.log('\nDry-run concluído. Rode com --execute (e --confirm-prod se for produção) para gravar.');
  } else {
    console.log('\nMerge aplicado.');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
