import fs from 'fs';

const data = JSON.parse(fs.readFileSync('tmp/dry-run-canvas-data.json', 'utf8'));
const canvasPath =
  'C:/Users/User/.cursor/projects/c-Users-User-drin-platform/canvases/cmv-custo-medio-dry-run-nov-dez.canvas.tsx';

const src = `import {
  Callout,
  Card,
  CardBody,
  CardHeader,
  Divider,
  Grid,
  H1,
  H2,
  H3,
  Stack,
  Stat,
  Table,
  Text,
} from 'cursor/canvas';

const DATA = ${JSON.stringify(data)} as const;

export default function CmvCustoMedioDryRun() {
  return (
    <Stack gap={20}>
      <Stack gap={6}>
        <H1>Dry-run custo médio — nov/dez 2026</H1>
        <Text tone="secondary">
          Somente leitura · produção · gerado {new Date(DATA.geradoEm).toLocaleString('pt-BR')} · zero
          writes
        </Text>
      </Stack>

      <Callout tone="info" title="Regra aplicada na simulação">
        custoMedio = média ponderada só das compras da própria loja no mês. Sem compra → PENDENTE
        (null). Sem herança de planilha/outra loja/mês anterior. Bonificação fora. Fator CX/FD/UN
        suspeito → PENDENTE. MANUAL legado seria sobrescrito; só MANUAL_TRAVADO com motivo
        permanece.
      </Callout>

      <Callout tone="warning" title="Cobertura dos dados">
        Ahú, Pilarzinho, Portão e Uberaba em 2026-11/2026-12: só Uberaba/nov tem saldos com qtd &gt;
        0. Dezembro ainda sem contagem/saldo positivo nas 4 lojas.
      </Callout>

      <Grid columns={4} gap={12}>
        <Stat value={String(DATA.resumo.mudancaEfetiva)} label="Mudancas efetivas" tone="warning" />
        <Stat value={String(DATA.resumo.renameOrigem)} label="So rename MEDIA→COMPRA_LOJA" />
        <Stat value={String(DATA.resumo.pendentes)} label="Ficariam PENDENTE" tone="danger" />
        <Stat
          value={String(DATA.resumo.impactoTotalReais)}
          label="Impacto R$ (qtd×Δ)"
          tone="danger"
        />
      </Grid>

      <H2>A) Itens que mudariam de fato (custo ou PENDENTE)</H2>
      <Text tone="secondary" size="small">
        Exclui rename puro MEDIA_MES_LOJA → COMPRA_LOJA com o mesmo número. Ordenado por |impacto|.
      </Text>
      <Table
        stickyHeader
        striped
        headers={['Loja', 'Mes', 'Produto', 'Qtd', 'Atual', 'Novo', 'Origem', 'Impacto R$', 'Detalhe']}
        columnAlign={['left', 'left', 'left', 'right', 'right', 'right', 'left', 'right', 'left']}
        rows={DATA.mudancas.map((m) => [
          m.loja,
          m.mes,
          m.produto,
          m.qtd,
          m.atual,
          m.novo,
          m.origem,
          m.impacto,
          m.detalhe,
        ])}
      />

      <H2>B) Ficariam PENDENTE</H2>
      <Table
        striped
        headers={['Loja', 'Mes', 'Produto', 'Qtd', 'Custo antes', 'Origem antes', 'Detalhe']}
        columnAlign={['left', 'left', 'left', 'right', 'right', 'left', 'left']}
        rows={DATA.pendentes.map((m) => [
          m.loja,
          m.mes,
          m.produto,
          m.qtd,
          m.antes,
          m.origemAntes,
          m.detalhe,
        ])}
      />

      <H2>C) Problema de unidade/fator</H2>
      <Table
        striped
        headers={['Loja', 'Mes', 'Produto', 'Qtd', 'Custo antes', 'Detalhe']}
        columnAlign={['left', 'left', 'left', 'right', 'right', 'left']}
        rows={DATA.fator.map((m) => [m.loja, m.mes, m.produto, m.qtd, m.antes, m.detalhe])}
        emptyMessage="Nenhum"
      />

      <H2>D) MANUAL encontrados</H2>
      <Table
        striped
        headers={['Loja', 'Mes', 'Produto', 'Qtd', 'Custo', 'Origem', 'Detalhe', 'Destino']}
        columnAlign={['left', 'left', 'left', 'right', 'right', 'left', 'left', 'left']}
        rows={DATA.manuais.map((m) => [
          m.loja,
          m.mes,
          m.produto,
          m.qtd,
          m.custo,
          m.origem,
          m.detalhe,
          m.destino,
        ])}
        emptyMessage="Nenhum"
      />

      <Divider />
      <H3>Proximos passos</H3>
      <Stack gap={8}>
        <Text>
          Aguardando aprovacao do dry-run. Depois: backup CSV/JSON em tmp/, aplicar so nov+dez/2026
          nas 4 lojas, rodar check-custo-medio-loja.ts ate 0 divergencias.
        </Text>
        <Text tone="secondary">
          Arquivos: tmp/dry-run-custo-medio-nov-dez.json e .csv · regra em
          src/lib/nfe/resolve-custo-medio.ts
        </Text>
      </Stack>
    </Stack>
  );
}
`;

fs.writeFileSync(canvasPath, src);
console.log('wrote', canvasPath);
