/**
 * Auditoria CMV Real — Uberaba 2026-11 (SOMENTE LEITURA).
 *
 * Usa montarFechamento({ readOnly: true }) — mesma conta da tela, sem gravar.
 *
 * npx tsx --env-file=.env.prod-backup scripts/export-cmv-uberaba-nov-auditoria.ts
 * npx tsx --env-file=.env.prod-backup scripts/export-cmv-uberaba-nov-auditoria.ts --out=v2
 */
import { config } from 'dotenv';
config({ path: '.env' });

import * as fs from 'fs';
import * as path from 'path';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  montarFechamento,
  parseAjustes,
  parseValoresManuais,
  type LinhaFechamento,
} from '../src/lib/nfe/fechamento';
import { parseVendaMesDetalhe } from '../src/lib/cmv-real/venda-liquida';
import { quantidadeEValorDeCompra, naturezaPorCfop, cfopDevolucao } from '../src/lib/nfe/bonificacao';
import { competenciaFromDataEntrada } from '../src/lib/nfe/dates';

const OWNER = 'cmk5ykusf0001jz04iwmf8xa8';
const STORE = 'uberaba';
const COMP = '2026-11';
const COMP_ANT = '2026-10';
const outSuffix =
  process.argv.find((a) => a.startsWith('--out='))?.split('=')[1] || '';

const prisma = new PrismaClient();

/** Bloqueia qualquer escrita neste processo. */
function assertReadOnlyClient() {
  const forbid = [
    'create',
    'createMany',
    'update',
    'updateMany',
    'upsert',
    'delete',
    'deleteMany',
  ] as const;
  const client = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(client)) {
    const model = client[key];
    if (!model || typeof model !== 'object') continue;
    const m = model as Record<string, unknown>;
    for (const op of forbid) {
      if (typeof m[op] === 'function') {
        m[op] = async (..._args: unknown[]) => {
          throw new Error(
            `BLOQUEADO (read-only): prisma.${key}.${op} — auditoria não grava no banco`,
          );
        };
      }
    }
  }
}

function n(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Prisma.Decimal) return v.toNumber();
  return Number(v);
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function jsonSafe(value: unknown): unknown {
  if (value == null) return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    // Prisma Decimal duck-typing
    if (typeof (o as { toNumber?: unknown }).toNumber === 'function' && typeof o.d === 'object') {
      try {
        return (o as { toNumber: () => number }).toNumber();
      } catch {
        /* fallthrough */
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = jsonSafe(v);
    return out;
  }
  if (typeof value === 'bigint') return value.toString();
  return value;
}

function serializeSaldo(s: {
  id: string;
  userId: string;
  storeSlug: string;
  competencia: string;
  estoqueInsumoId: string;
  qtdFinal: Prisma.Decimal;
  custoMedio: Prisma.Decimal | null;
  custoOrigem: string | null;
  custoOrigemDetalhe: string | null;
  origem: string;
  createdAt: Date;
  updatedAt: Date;
} | null) {
  if (!s) return null;
  return {
    id: s.id,
    userId: s.userId,
    storeSlug: s.storeSlug,
    competencia: s.competencia,
    estoqueInsumoId: s.estoqueInsumoId,
    qtdFinal: n(s.qtdFinal),
    custoMedio: s.custoMedio != null ? n(s.custoMedio) : null,
    custoOrigem: s.custoOrigem,
    custoOrigemDetalhe: s.custoOrigemDetalhe,
    origem: s.origem,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

function passoAPassoLinha(l: LinhaFechamento) {
  const consumoQtdBruto =
    l.estoqueInicial +
    l.comprasQtd +
    l.transfRecebidaQtd -
    l.transfEnviadaQtd -
    l.desperdicioQtd -
    l.estoqueFinal;
  return {
    formulaConsumoQtd:
      'inicial + compras + transfRecebida - transfEnviada - desperdicio - final',
    formulaConsumoValor: 'max(0, consumoQtd) * valorMedio',
    formulaValorMedio:
      '(ini*custoIni + comprasValor + transfRecValor) / (ini + comprasQtd + transfRecQtd); denom 0 -> custoIni',
    estoqueInicial: l.estoqueInicial,
    custoMedioInicial: l.custoMedioInicial,
    comprasQtd: l.comprasQtd,
    comprasValor: l.comprasValor,
    transfRecebidaQtd: l.transfRecebidaQtd,
    transfRecebidaValor: l.transfRecebidaValor,
    transfEnviadaQtd: l.transfEnviadaQtd,
    transfEnviadaValor: l.transfEnviadaValor,
    desperdicioQtd: l.desperdicioQtd,
    desperdicioValor: l.desperdicioValor,
    estoqueFinal: l.estoqueFinal,
    custoMedioFinal: l.custoMedioFinal,
    valorMedio: l.valorMedio,
    consumoQtdBruto: round4(consumoQtdBruto),
    consumoQtdAposRegra: l.consumoQtd,
    consumoValorAposRegra: l.consumoValor,
    fonte:
      'src/lib/nfe/calcular-linha-cmv.ts -> calcularConsumoDaLinha (via montarFechamento)',
  };
}

async function main() {
  assertReadOnlyClient();

  const host = (process.env.DATABASE_URL || '').match(/@([^/?]+)/)?.[1] ?? '?';
  console.log(`host=${host} loja=${STORE} competencia=${COMP} modo=readOnly`);

  // ── 1) Cálculo oficial (mesma função da tela) ──────────────────────────
  const oficial = await montarFechamento({
    tenantUserId: OWNER,
    storeSlug: STORE,
    competencia: COMP,
    readOnly: true,
  });
  const linhaById = new Map(oficial.linhas.map((l) => [l.estoqueInsumoId, l]));

  // ── 2) Catálogo + saldos + lançamentos (dump completo) ─────────────────
  const allConfigs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: OWNER },
    include: {
      estoqueInsumo: { select: { id: true, nome: true, unidade: true } },
    },
    orderBy: [{ secao: 'asc' }, { ordem: 'asc' }],
  });

  const [saldosIni, saldosFim, lancsComp, lancsDataNov] = await Promise.all([
    prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP_ANT },
    }),
    prisma.cmvSaldoEstoque.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP },
    }),
    prisma.cmvLancamento.findMany({
      where: { userId: OWNER, storeSlug: STORE, competencia: COMP },
      include: {
        nfeItem: {
          select: {
            id: true,
            descricao: true,
            cfop: true,
            quantidade: true,
            quantidadeConvertida: true,
            fatorConversao: true,
            custoUnitario: true,
            valorBruto: true,
            valorLiquido: true,
            unidadeComercial: true,
            unidadeConvertida: true,
            alertas: true,
            status: true,
            nota: {
              select: {
                id: true,
                numero: true,
                chaveAcesso: true,
                dataEntrada: true,
                status: true,
                valorTotal: true,
                competencia: true,
                fornecedor: {
                  select: {
                    id: true,
                    cnpj: true,
                    razaoSocial: true,
                    nomeFantasia: true,
                  },
                },
              },
            },
          },
        },
        transferenciaItem: {
          select: {
            id: true,
            lado: {
              select: {
                tipo: true,
                transferencia: {
                  select: {
                    id: true,
                    numeroDocumento: true,
                    lojaOrigem: true,
                    lojaDestino: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: [{ data: 'asc' }, { id: 'asc' }],
    }),
    // data em novembro (Brasília aproximada via UTC-3 range) — filtro fino depois
    prisma.cmvLancamento.findMany({
      where: {
        userId: OWNER,
        storeSlug: STORE,
        data: {
          gte: new Date('2026-11-01T03:00:00.000Z'),
          lt: new Date('2026-12-01T03:00:00.000Z'),
        },
        NOT: { competencia: COMP },
      },
      select: {
        id: true,
        tipo: true,
        data: true,
        competencia: true,
        estoqueInsumoId: true,
        quantidade: true,
        valorTotal: true,
      },
    }),
  ]);

  const iniBy = new Map(saldosIni.map((s) => [s.estoqueInsumoId, s]));
  const fimBy = new Map(saldosFim.map((s) => [s.estoqueInsumoId, s]));
  const lancsBy = new Map<string, typeof lancsComp>();
  for (const l of lancsComp) {
    const arr = lancsBy.get(l.estoqueInsumoId) ?? [];
    arr.push(l);
    lancsBy.set(l.estoqueInsumoId, arr);
  }

  const idsComMovimento = new Set<string>();
  for (const s of saldosIni) {
    if (n(s.qtdFinal) !== 0) idsComMovimento.add(s.estoqueInsumoId);
  }
  for (const s of saldosFim) {
    if (n(s.qtdFinal) !== 0) idsComMovimento.add(s.estoqueInsumoId);
  }
  for (const l of lancsComp) idsComMovimento.add(l.estoqueInsumoId);

  const configsExport = allConfigs.filter(
    (c) => c.ativo || idsComMovimento.has(c.estoqueInsumoId),
  );

  function serializeLancamento(l: (typeof lancsComp)[number]) {
    const item = l.nfeItem;
    const nota = item?.nota;
    const transf = l.transferenciaItem?.lado?.transferencia;
    const cfop = item?.cfop ?? null;
    const natureza = cfop ? naturezaPorCfop(cfop) : null;
    const bonificacao = natureza === 'BONIFICACAO';
    const numero =
      nota?.numero != null
        ? String(nota.numero)
        : transf?.numeroDocumento ?? null;
    const compraAssinada =
      l.tipo === 'COMPRA_NFE' || l.tipo === 'COMPRA_MANUAL'
        ? quantidadeEValorDeCompra({
            quantidade: n(l.quantidade),
            valor: n(l.valorTotal),
            cfop: l.tipo === 'COMPRA_NFE' ? cfop : null,
          })
        : null;
    return {
      id: l.id,
      tipo: l.tipo,
      data: l.data.toISOString(),
      dataBrasilia: l.data.toLocaleDateString('en-CA', {
        timeZone: 'America/Sao_Paulo',
      }),
      competencia: l.competencia,
      estoqueInsumoId: l.estoqueInsumoId,
      quantidade: n(l.quantidade),
      unidade: l.unidade,
      valorTotal: n(l.valorTotal),
      nfeItemId: l.nfeItemId,
      transferenciaItemId: l.transferenciaItemId,
      lojaOrigem: l.lojaOrigem ?? null,
      lojaDestino: l.lojaDestino ?? null,
      observacao: l.observacao ?? null,
      cfop,
      numero,
      bonificacao,
      compraAssinada,
      naturezaCfop: natureza,
      cfopDevolucao: cfop ? cfopDevolucao(cfop) : false,
      transferencia: transf
        ? {
            id: transf.id,
            numeroDocumento: transf.numeroDocumento,
            lojaOrigem: transf.lojaOrigem,
            lojaDestino: transf.lojaDestino,
            ladoTipo: l.transferenciaItem?.lado?.tipo ?? null,
          }
        : null,
      nfeItem: item
        ? {
            id: item.id,
            descricao: item.descricao,
            cfop: item.cfop,
            quantidade: n(item.quantidade),
            quantidadeConvertida:
              item.quantidadeConvertida != null
                ? n(item.quantidadeConvertida)
                : null,
            fatorConversao:
              item.fatorConversao != null ? n(item.fatorConversao) : null,
            custoUnitario:
              item.custoUnitario != null ? n(item.custoUnitario) : null,
            valorBruto: n(item.valorBruto),
            valorLiquido:
              item.valorLiquido != null ? n(item.valorLiquido) : null,
            unidadeComercial: item.unidadeComercial,
            unidadeConvertida: item.unidadeConvertida,
            status: item.status,
            alertas: item.alertas,
            nota: nota
              ? {
                  id: nota.id,
                  numero: nota.numero,
                  chaveAcesso: nota.chaveAcesso,
                  dataEntrada: nota.dataEntrada.toISOString(),
                  status: nota.status,
                  valorTotal: n(nota.valorTotal),
                  competencia: nota.competencia,
                  fornecedor: {
                    id: nota.fornecedor.id,
                    cnpj: nota.fornecedor.cnpj,
                    razaoSocial: nota.fornecedor.razaoSocial,
                    nomeFantasia: nota.fornecedor.nomeFantasia,
                  },
                }
              : null,
          }
        : null,
    };
  }

  const itens = configsExport.map((cfg) => {
    const id = cfg.estoqueInsumoId;
    const oficialLinha = linhaById.get(id) ?? null;
    const lancs = (lancsBy.get(id) ?? []).map(serializeLancamento);
    return {
      estoqueInsumoId: id,
      nome: cfg.estoqueInsumo.nome,
      secao: cfg.secao,
      unidade: cfg.unidade,
      ordem: cfg.ordem,
      ativo: cfg.ativo,
      inclusoNoFechamentoOficial: oficialLinha != null,
      saldo2026_10: serializeSaldo(iniBy.get(id) ?? null),
      saldo2026_11: serializeSaldo(fimBy.get(id) ?? null),
      lancamentos: lancs,
      calculoOficial: oficialLinha
        ? {
            estoqueInicial: oficialLinha.estoqueInicial,
            custoMedioInicial: oficialLinha.custoMedioInicial,
            custoOrigemInicial: oficialLinha.custoOrigemInicial,
            custoOrigemDetalheInicial: oficialLinha.custoOrigemDetalheInicial,
            comprasQtd: oficialLinha.comprasQtd,
            comprasValor: oficialLinha.comprasValor,
            comprasPorSemana: oficialLinha.comprasPorSemana,
            transfEnviadaQtd: oficialLinha.transfEnviadaQtd,
            transfEnviadaValor: oficialLinha.transfEnviadaValor,
            transfRecebidaQtd: oficialLinha.transfRecebidaQtd,
            transfRecebidaValor: oficialLinha.transfRecebidaValor,
            desperdicioQtd: oficialLinha.desperdicioQtd,
            desperdicioValor: oficialLinha.desperdicioValor,
            estoqueFinal: oficialLinha.estoqueFinal,
            custoMedioFinal: oficialLinha.custoMedioFinal,
            custoOrigemFinal: oficialLinha.custoOrigemFinal,
            custoOrigemDetalheFinal: oficialLinha.custoOrigemDetalheFinal,
            consumoQtd: oficialLinha.consumoQtd,
            consumoValor: oficialLinha.consumoValor,
            valorMedio: oficialLinha.valorMedio,
            passoAPasso: passoAPassoLinha(oficialLinha),
            fonte: 'src/lib/nfe/fechamento.ts -> montarFechamento -> LinhaFechamento',
          }
        : null,
    };
  });

  // ── 3) Totais oficiais ─────────────────────────────────────────────────
  const vendaMesDetalhe = parseVendaMesDetalhe(oficial.fechamento.vendaMesDetalhe);
  const ajustes = parseAjustes(oficial.fechamento.ajustes);
  const valoresManuais = parseValoresManuais(oficial.fechamento.valoresManuais);

  const totaisOficiais = {
    fonte: {
      servico: 'src/lib/nfe/fechamento.ts -> montarFechamento',
      rotaTela: 'GET /api/cmv-real/fechamento -> app/api/cmv-real/fechamento/route.ts',
      ui: 'app/(app)/cmv-real/fechamento/page.tsx (totais.cmv* / totais.vendaMes)',
      readOnly: true,
      nota:
        'readOnly=true: nao executa preencherCustosPendentesFechamento; usa custos ja gravados nos saldos.',
    },
    fechamento: {
      id: oficial.fechamento.id,
      status: oficial.fechamento.status,
      vendaMes:
        oficial.fechamento.vendaMes != null
          ? n(oficial.fechamento.vendaMes)
          : null,
      vendaMesOrigem: oficial.fechamento.vendaMesOrigem,
      vendaMesDetalhe,
      ajustes,
      valoresManuais,
      fechadoEm: oficial.fechamento.fechadoEm?.toISOString() ?? null,
      contagemId: oficial.fechamento.contagemId,
    },
    totais: oficial.totais,
    porSecao: {
      materiaPrima: {
        cmv: oficial.totais.cmvMp,
        consumoValor: oficial.totais.consumoMp,
        ritmoCompras: oficial.totais.ritmo.materiaPrima,
        fonteCmv:
          'soma linhas.consumoValor onde secao=MATERIA_PRIMA -> cmvMpDeConsumo; override: valoresManuais.cmvMp',
      },
      embalagens: {
        cmv: oficial.totais.cmvEmbalagens,
        ritmoCompras: oficial.totais.ritmo.embalagens,
        fonteCmv:
          'soma linhas.consumoValor onde secao=EMBALAGEM; override: valoresManuais.cmvEmbalagens',
      },
      bebidas: {
        cmv: oficial.totais.cmvBebidas,
        ritmoCompras: oficial.totais.ritmo.bebidas,
        fonteCmv:
          'soma linhas.consumoValor onde secao=BEBIDA; override: valoresManuais.cmvBebidas',
      },
      geral: {
        cmv: oficial.totais.cmvTotal,
        consumoValor: oficial.totais.consumoValor,
        comprasValor: oficial.totais.comprasValor,
        transfEnviadaValor: oficial.totais.transfEnviadaValor,
        transfRecebidaValor: oficial.totais.transfRecebidaValor,
        ajustesValor: oficial.totais.ajustesValor,
        vendaMes: oficial.totais.vendaMes,
        pctCmv: oficial.totais.cmvTotal.pct,
        custoRefeicoes: oficial.totais.custoRefeicoes,
        pctCmvMpBruto: oficial.totais.pctCmvMpBruto,
        temManualCmv: oficial.totais.temManualCmv ?? false,
        fonteCmvTotal:
          'cmvMp.valor + cmvEmbalagens.valor + cmvBebidas.valor (apos overrides manuais). Ajustes (ajustesValor) NAO entram no CMV total — so listados. Refeicoes NAO abatem CMV MP (cmvMpDeConsumo). CMV% = cmv / vendaMes.',
      },
    },
    pendencias: oficial.pendencias,
    secoesSemSaldoFinal: oficial.secoesSemSaldoFinal,
    orfaosCatalogoCount: oficial.orfaosCatalogoCount,
    refeicoes: oficial.refeicoes,
  };

  // ── 4) Itens fora do catálogo / anomalias ──────────────────────────────
  const ativoIds = new Set(
    allConfigs.filter((c) => c.ativo).map((c) => c.estoqueInsumoId),
  );
  const configById = new Map(allConfigs.map((c) => [c.estoqueInsumoId, c]));

  const nomesExtras = await prisma.estoqueInsumo.findMany({
    where: {
      id: {
        in: [
          ...new Set(
            lancsComp
              .filter((l) => !ativoIds.has(l.estoqueInsumoId))
              .map((l) => l.estoqueInsumoId),
          ),
        ],
      },
    },
    select: { id: true, nome: true },
  });
  const nomeExtraById = new Map(nomesExtras.map((x) => [x.id, x.nome]));

  const lancamentosForaCatalogoAtivo = lancsComp
    .filter((l) => !ativoIds.has(l.estoqueInsumoId))
    .map((l) => {
      const cfg = configById.get(l.estoqueInsumoId);
      return {
        id: l.id,
        tipo: l.tipo,
        data: l.data.toISOString(),
        competencia: l.competencia,
        estoqueInsumoId: l.estoqueInsumoId,
        nome:
          cfg?.estoqueInsumo.nome ??
          nomeExtraById.get(l.estoqueInsumoId) ??
          null,
        configAtivo: cfg?.ativo ?? null,
        semConfig: !cfg,
        quantidade: n(l.quantidade),
        valorTotal: n(l.valorTotal),
        nfeNumero: l.nfeItem?.nota?.numero ?? null,
        nfeStatus: l.nfeItem?.nota?.status ?? null,
        descricaoNf: l.nfeItem?.descricao ?? null,
        fornecedor:
          l.nfeItem?.nota?.fornecedor?.nomeFantasia ||
          l.nfeItem?.nota?.fornecedor?.razaoSocial ||
          null,
      };
    });

  // NFe itens Uberaba nov sem lançamento
  const notasNov = await prisma.nfeNota.findMany({
    where: {
      userId: OWNER,
      storeSlug: STORE,
      competencia: COMP,
    },
    select: {
      id: true,
      numero: true,
      status: true,
      valorTotal: true,
      dataEntrada: true,
      chaveAcesso: true,
      fornecedor: {
        select: { cnpj: true, razaoSocial: true, nomeFantasia: true },
      },
      itens: {
        select: {
          id: true,
          descricao: true,
          valorBruto: true,
          valorLiquido: true,
          status: true,
          estoqueInsumoId: true,
          cfop: true,
          quantidade: true,
          lancamento: { select: { id: true } },
        },
      },
    },
  });

  const nfeItensSemLancamento = notasNov.flatMap((nota) =>
    nota.itens
      .filter((it) => !it.lancamento)
      .map((it) => ({
        nfeItemId: it.id,
        descricao: it.descricao,
        valorBruto: n(it.valorBruto),
        valorLiquido: it.valorLiquido != null ? n(it.valorLiquido) : null,
        quantidade: n(it.quantidade),
        cfop: it.cfop,
        itemStatus: it.status,
        estoqueInsumoId: it.estoqueInsumoId,
        nota: {
          id: nota.id,
          numero: nota.numero,
          status: nota.status,
          dataEntrada: nota.dataEntrada.toISOString(),
          valorTotal: n(nota.valorTotal),
          fornecedor:
            nota.fornecedor.nomeFantasia || nota.fornecedor.razaoSocial,
          fornecedorCnpj: nota.fornecedor.cnpj,
        },
      })),
  );

  const notasNaoAprovadas = notasNov
    .filter((n) => n.status !== 'APROVADA')
    .map((nota) => ({
      id: nota.id,
      numero: nota.numero,
      status: nota.status,
      valorTotal: n(nota.valorTotal),
      dataEntrada: nota.dataEntrada.toISOString(),
      chaveAcesso: nota.chaveAcesso,
      fornecedor: nota.fornecedor.nomeFantasia || nota.fornecedor.razaoSocial,
      fornecedorCnpj: nota.fornecedor.cnpj,
      qtdItens: nota.itens.length,
    }));

  // Data vs competência
  const lancCompNovDataOutroMes = lancsComp
    .filter((l) => competenciaFromDataEntrada(l.data) !== COMP)
    .map((l) => ({
      id: l.id,
      tipo: l.tipo,
      data: l.data.toISOString(),
      competenciaData: competenciaFromDataEntrada(l.data),
      competencia: l.competencia,
      estoqueInsumoId: l.estoqueInsumoId,
      quantidade: n(l.quantidade),
      valorTotal: n(l.valorTotal),
    }));

  const lancDataNovCompOutra = lancsDataNov.map((l) => ({
    id: l.id,
    tipo: l.tipo,
    data: l.data.toISOString(),
    competenciaData: competenciaFromDataEntrada(l.data),
    competencia: l.competencia,
    estoqueInsumoId: l.estoqueInsumoId,
    quantidade: n(l.quantidade),
    valorTotal: n(l.valorTotal),
  }));

  const foraDoCatalogo = {
    lancamentosForaCatalogoAtivo,
    nfeItensSemLancamento,
    notasNaoAprovadas,
    lancamentosCompetenciaNovDataOutroMes: lancCompNovDataOutroMes,
    lancamentosDataNovCompetenciaOutra: lancDataNovCompOutra,
  };

  // ── 5) Regras documentadas ─────────────────────────────────────────────
  const regras = {
    consumoNegativo: {
      comportamento: 'Zera. Se consumoQtd < 0 ou consumoValor < 0, ambos ficam max(0, valor).',
      arquivo: 'src/lib/nfe/consumo-nao-negativo.ts',
      funcao: 'aplicarRegraConsumoNaoNegativo',
      chamadaEm: 'src/lib/nfe/fechamento.ts -> montarFechamento',
      comentarioCabecalho:
        'Regra: consumo negativo (qtd ou R$) e zerado - vale para todas as competencias.',
    },
    transferencia: {
      comportamento:
        'TRANSFERENCIA_ENTRADA soma qtd/valor nas entradas (entra no valor medio e no consumo). TRANSFERENCIA_SAIDA subtrai do consumo (abate como na planilha). Valores vem de valorTotal do lancamento.',
      arquivo: 'src/lib/nfe/fechamento.ts',
      funcao: 'montarFechamento (loop de linhas)',
      formula:
        'consumoQtd = inicial + compras + transfRecebida - transfEnviada - desperdicio - final',
    },
    desperdicio: {
      comportamento:
        'DESPERDICIO subtrai qtd do consumo. No valor: se valorTotal do lancamento > 0 (ou qtd=0), usa valorTotal; senao estima desperdicioQtd * custoMedio (valor medio ponderado).',
      arquivo: 'src/lib/nfe/fechamento.ts',
      funcao: 'montarFechamento (despValorEfetivo)',
    },
    bonificacaoEDevolucao: {
      comportamento:
        'No fechamento, quantidadeEValorDeCompra so inverte sinal para CFOP de devolucao (1xxx/2xxx). Bonificacao CFOP 5910/6910 NAO zera valor no fechamento (entra nas compras); porem ignorarNoCustoDoSaldo exclui bonificacao/devolucao/troca da media de custo do saldo.',
      arquivo: 'src/lib/nfe/bonificacao.ts',
      funcoes: [
        'quantidadeEValorDeCompra',
        'cfopDevolucao',
        'naturezaPorCfop',
        'ignorarNoCustoDoSaldo',
      ],
      cfopsDevolucao: '4 digitos comecando com 1 ou 2',
      cfopsBonificacao: ['5910', '6910'],
    },
    valorMedio: {
      comportamento:
        'custoMedio interno = (inicial*(custoMedioInicial??0) + comprasValor + transfRecebidaValor) / (inicial + comprasQtd + transfRecebidaQtd). Se entradasQtd==0, usa custoMedioFinal ?? custoMedioInicial ?? 0. Se custoMedioInicial e null, a parcela do estoque inicial no numerador usa 0 (nao o final). Estoque inicial negativo entra na conta como esta (nao e clampeado antes).',
      arquivo: 'src/lib/nfe/fechamento.ts',
      funcao: 'montarFechamento (variavel custoMedio no loop)',
      observacao:
        'O campo valorMedio NAO e retornado em LinhaFechamento; esta auditoria o constroi com a mesma formula e expoe em calculoOficial.valorMedio / passoAPasso.',
    },
    vendaECmvPct: {
      comportamento:
        'CMV% = cmvSecao.valor / vendaMes (fechamento.vendaMes). Venda vem do registro CmvFechamento (pode ser Saipos liquida + ajuste). Abatimentos da venda liquida Saipos (taxas>limite, consumo interno, creditos) estao em vendaMesDetalhe - ja embutidos no numero gravado em vendaMes quando origem Saipos. Ajustes de fechamento (lista ajustes[]) NAO alteram o CMV total. Overrides manuais (valoresManuais.cmvMp/Embalagens/Bebidas) substituem o CMV da secao. Refeicoes: custoRefeicoes e informativo; cmvMpDeConsumo NAO abate refeicoes do CMV MP.',
      arquivos: [
        'src/lib/nfe/fechamento.ts -> montarFechamento / aplicarValoresManuaisNosTotais',
        'src/lib/cmv-real/refeicoes.ts -> cmvMpDeConsumo / calcularCustoRefeicoes',
        'src/lib/cmv-real/venda-liquida.ts -> parseVendaMesDetalhe / venda liquida Saipos',
      ],
    },
  };

  // ── Contagens console ──────────────────────────────────────────────────
  const lancPorTipo: Record<string, number> = {};
  for (const l of lancsComp) {
    lancPorTipo[l.tipo] = (lancPorTipo[l.tipo] ?? 0) + 1;
  }

  const payload = {
    meta: {
      loja: STORE,
      lojaLabel: 'Uberaba',
      competencia: COMP,
      competenciaInicial: COMP_ANT,
      geradoEm: new Date().toISOString(),
      modo: 'readOnly',
      ownerUserId: OWNER,
      hostDb: host,
      qtdItensExportados: itens.length,
      qtdLinhasOficiais: oficial.linhas.length,
      qtdLancamentosCompetencia: lancsComp.length,
      lancamentosPorTipo: lancPorTipo,
    },
    totaisOficiais,
    itens,
    foraDoCatalogo,
    regras,
  };

  const outDir = path.join(process.cwd(), 'docs');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const baseName = outSuffix
    ? `cmv-auditoria-uberaba-${COMP}-${outSuffix}`
    : `cmv-auditoria-uberaba-${COMP}`;
  const outJson = path.join(outDir, `${baseName}.json`);
  fs.writeFileSync(outJson, JSON.stringify(jsonSafe(payload), null, 2), 'utf8');

  // XML resumido (mesmo espírito do export anterior, com cálculo oficial)
  const xmlLines: string[] = [];
  xmlLines.push('<?xml version="1.0" encoding="UTF-8"?>');
  xmlLines.push(
    `<auditoriaCmvReal loja="${STORE}" competencia="${COMP}" geradoEm="${payload.meta.geradoEm}" itens="${itens.length}">`,
  );
  for (const it of itens) {
    const c = it.calculoOficial;
    xmlLines.push(
      `  <item id="${it.estoqueInsumoId}" nome="${escapeXml(it.nome)}" secao="${it.secao}" ativo="${it.ativo}" estoqueInicial="${c?.estoqueInicial ?? ''}" comprasQtd="${c?.comprasQtd ?? ''}" comprasValor="${c?.comprasValor ?? ''}" valorMedio="${c?.valorMedio ?? ''}" estoqueFinal="${c?.estoqueFinal ?? ''}" consumoQtd="${c?.consumoQtd ?? ''}" consumoValor="${c?.consumoValor ?? ''}" qtdLancamentos="${it.lancamentos.length}" />`,
    );
  }
  xmlLines.push(
    `  <totais cmvMp="${oficial.totais.cmvMp.valor}" cmvEmbalagens="${oficial.totais.cmvEmbalagens.valor}" cmvBebidas="${oficial.totais.cmvBebidas.valor}" cmvTotal="${oficial.totais.cmvTotal.valor}" vendaMes="${oficial.totais.vendaMes ?? ''}" />`,
  );
  xmlLines.push('</auditoriaCmvReal>');
  const outXml = path.join(outDir, `${baseName}.xml`);
  fs.writeFileSync(outXml, xmlLines.join('\n'), 'utf8');

  console.log(`JSON: ${outJson}`);
  console.log(`XML:  ${outXml}`);
  console.log(`itens=${itens.length} linhasOficiais=${oficial.linhas.length}`);
  console.log('lancamentosPorTipo=', JSON.stringify(lancPorTipo));
  console.log(
    `CMV oficial → MP=${oficial.totais.cmvMp.valor} EMB=${oficial.totais.cmvEmbalagens.valor} BEB=${oficial.totais.cmvBebidas.valor} TOTAL=${oficial.totais.cmvTotal.valor} vendaMes=${oficial.totais.vendaMes}`,
  );
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
