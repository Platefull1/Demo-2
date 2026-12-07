import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';

config({ path: '.env.local' });
const prisma = new PrismaClient();

function n(v) {
  if (v == null) return 0;
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}
function r2(x) {
  return Math.round(x * 100) / 100;
}

async function main() {
  const store = 'uberaba';
  const compOut = '2026-10';

  const saldos = await prisma.cmvSaldoEstoque.findMany({
    where: { storeSlug: store, competencia: compOut },
  });
  if (!saldos.length) {
    console.log('Nenhum saldo 2026-10 para uberaba');
    return;
  }
  const userId = saldos[0].userId;

  const [configs, insumos] = await Promise.all([
    prisma.cmvRealInsumoConfig.findMany({
      where: { userId, secao: 'MATERIA_PRIMA' },
      select: { estoqueInsumoId: true, ativo: true, secao: true },
    }),
    prisma.estoqueInsumo.findMany({
      where: { id: { in: [...new Set(saldos.map((s) => s.estoqueInsumoId))] } },
      select: { id: true, nome: true },
    }),
  ]);

  const nome = new Map(insumos.map((i) => [i.id, i.nome]));
  const cfgMp = new Map(configs.map((c) => [c.estoqueInsumoId, c]));
  const saldoById = new Map(saldos.map((s) => [s.estoqueInsumoId, s]));

  // A = saldo out de todo item com config MATERIA_PRIMA (ativo ou não)
  const A = [];
  for (const c of configs) {
    const s = saldoById.get(c.estoqueInsumoId);
    const qtd = s ? n(s.qtdFinal) : 0;
    const custo = s?.custoMedio != null ? n(s.custoMedio) : null;
    const valor = r2(qtd * (custo ?? 0));
    if (!s && qtd === 0) continue; // sem linha de saldo → não entra em A
    if (!s) continue;
    A.push({
      id: c.estoqueInsumoId,
      nome: nome.get(c.estoqueInsumoId) || c.estoqueInsumoId,
      qtd,
      custo,
      valor,
      ativo: c.ativo,
      custoOrigem: s.custoOrigem,
    });
  }

  // B = o que montarFechamento(nov) usa como inicial: config MP ativa + saldo out
  // (item ativo sem saldo → qtd/custo 0; entra em B só se quiseremos "vice-versa")
  const B = [];
  for (const c of configs.filter((x) => x.ativo)) {
    const s = saldoById.get(c.estoqueInsumoId);
    const qtd = s ? n(s.qtdFinal) : 0;
    const custo = s?.custoMedio != null ? n(s.custoMedio) : null;
    B.push({
      id: c.estoqueInsumoId,
      nome: nome.get(c.estoqueInsumoId) || c.estoqueInsumoId,
      qtd,
      custo,
      valor: r2(qtd * (custo ?? 0)),
      temSaldoOut: !!s,
      custoOrigem: s?.custoOrigem ?? null,
    });
  }

  const totalA = r2(A.reduce((a, x) => a + x.valor, 0));
  const totalB = r2(B.reduce((a, x) => a + x.valor, 0));

  const mapA = new Map(A.map((x) => [x.id, x]));
  const mapB = new Map(B.map((x) => [x.id, x]));

  const soEmA = A.filter((x) => !mapB.has(x.id));
  const soEmB = B.filter((x) => !mapA.has(x.id)); // ativo MP sem estar em A = sem saldo out (A exige saldo)
  // Recalcular soEmB: B tem todos ativos; A só quem tem saldo. Itens B sem saldo:
  const emBSemSaldo = B.filter((x) => !x.temSaldoOut);
  const emBComSaldoNaoEmA = B.filter((x) => x.temSaldoOut && !mapA.has(x.id)); // impossível se A = todos cfg MP com saldo

  const diffs = [];
  for (const a of A) {
    const b = mapB.get(a.id);
    if (!b) {
      diffs.push({
        produto: a.nome,
        A: { qtd: a.qtd, custo: a.custo, valor: a.valor },
        B: null,
        diff: r2(0 - a.valor),
        motivo: a.ativo === false ? 'item inativo no catálogo' : 'fora do catálogo / não entra no fechamento',
      });
      continue;
    }
    if (r2(a.valor) !== r2(b.valor) || a.qtd !== b.qtd || a.custo !== b.custo) {
      let motivo = 'outro';
      if (a.custo == null && a.qtd > 0) motivo = 'custo pendente';
      else if (a.custo !== b.custo) motivo = 'custo recalculado / divergente';
      else if (a.qtd !== b.qtd) motivo = 'qtd divergente';
      diffs.push({
        produto: a.nome,
        A: { qtd: a.qtd, custo: a.custo, valor: a.valor },
        B: { qtd: b.qtd, custo: b.custo, valor: b.valor },
        diff: r2(b.valor - a.valor),
        motivo,
      });
    }
  }

  // Órfãos: saldo out com valor, sem config MP (podem ser emb/beb ou sem cfg)
  const orfaosComSaldo = saldos
    .filter((s) => !cfgMp.has(s.estoqueInsumoId) && n(s.qtdFinal) > 0)
    .map((s) => ({
      id: s.estoqueInsumoId,
      nome: nome.get(s.estoqueInsumoId) || s.estoqueInsumoId,
      qtd: n(s.qtdFinal),
      custo: s.custoMedio != null ? n(s.custoMedio) : null,
      valor: r2(n(s.qtdFinal) * (s.custoMedio != null ? n(s.custoMedio) : 0)),
      motivo: 'saldo out sem config MATERIA_PRIMA (outra seção ou fora do catálogo)',
    }));

  console.log(
    JSON.stringify(
      {
        totalA,
        totalB,
        diffTotais: r2(totalB - totalA),
        nA: A.length,
        nB: B.length,
        soEmA: soEmA.map((x) => ({
          produto: x.nome,
          qtd: x.qtd,
          custo: x.custo,
          valor: x.valor,
          motivo: x.ativo === false ? 'item inativo no catálogo' : 'não está em B',
        })),
        soEmB_ativosMpSemSaldoOut: emBSemSaldo
          .filter((x) => true)
          .slice(0, 0), // listados abaixo só se relevante
        ativosMpSemLinhaSaldoOut: emBSemSaldo.length,
        // não listar centenas de zeros; só os com... todos são zero
        diffsAneB: diffs,
        nota: 'B lê o mesmo CmvSaldoEstoque 2026-10; divergência de valor no mesmo id só ocorreria se houvesse outra fonte. Diferença típica = item MP inativo em A e excluído de B.',
        orfaosSaldoOutNaoMpCount: orfaosComSaldo.length,
        orfaosSaldoOutNaoMpValor: r2(orfaosComSaldo.reduce((a, x) => a + x.valor, 0)),
      },
      null,
      2,
    ),
  );

  // Linhas A≠B explícitas + só em A
  console.log('\n--- LINHAS A≠B / só em A ---');
  for (const d of diffs) console.log(JSON.stringify(d));
  console.log('\n--- SÓ EM A ---');
  for (const x of soEmA) console.log(JSON.stringify(x));
  console.log('\n--- SÓ EM B (ativo MP sem saldo out; qtd=0) count ---', emBSemSaldo.length);
}

main()
  .catch((e) => {
    console.error('ERRO:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
