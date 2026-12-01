'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useStockSession } from '../../estoque/hooks/useStockSession';
import { useProdutosEstoque, construirSessoes } from '../../estoque/hooks/useProdutosEstoque';
import { useEstoqueConfig } from '../../estoque/hooks/useEstoqueConfig';
import { HomeScreen } from '../../estoque/components/HomeScreen';
import { Button } from '@/components/ui/button';
import type { LojaSelecao } from '@/lib/store-access';

interface EstoqueAccess {
  allowedStoreSlugs: string[] | null;
  lojas: LojaSelecao[];
  lojaTravada: boolean;
  lojaNaoConfigurada: boolean;
  singleStoreSlug: string | null;
}

export default function EstoqueVisaoGeralPage() {
  const router = useRouter();
  const [showLojaModal, setShowLojaModal] = useState(false);
  const [access, setAccess] = useState<EstoqueAccess | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  const { config, productOrder, hydrated: configHydrated } = useEstoqueConfig();
  const {
    sessions,
    hydrated,
    iniciarContagem,
    retomarContagem,
    excluirContagem,
    flushPendingSavesAsync,
  } = useStockSession();
  const { produtos, refetch } = useProdutosEstoque(config, productOrder);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/estoque/access')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: EstoqueAccess & { ok?: boolean }) => {
        if (cancelled) return;
        setAccess({
          allowedStoreSlugs: data.allowedStoreSlugs ?? null,
          lojas: Array.isArray(data.lojas) ? data.lojas : [],
          lojaTravada: Boolean(data.lojaTravada),
          lojaNaoConfigurada: Boolean(data.lojaNaoConfigurada),
          singleStoreSlug: data.singleStoreSlug ?? null,
        });
      })
      .catch(() => {
        if (!cancelled) setAccessError('Não foi possível carregar o escopo de lojas.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const lojasComContagemAtiva = new Set(
    sessions
      .filter((s) => s.status === 'em_andamento' && s.lojaNome)
      .map((s) => s.lojaNome!.trim().toLowerCase()),
  );

  const lojasDisponiveisParaNova = (access?.lojas ?? []).filter(
    (loja) => !lojasComContagemAtiva.has(loja.nome.trim().toLowerCase()),
  );

  const handleIniciarComLoja = useCallback(
    async (lojaNome?: string) => {
      setShowLojaModal(false);
      setStartError(null);

      const lojaNorm = typeof lojaNome === 'string' ? lojaNome.trim() : '';
      if (!lojaNorm) {
        setStartError('Selecione uma loja para iniciar a contagem.');
        return;
      }

      const jaAtiva = sessions.some(
        (s) =>
          s.status === 'em_andamento' &&
          s.lojaNome?.trim().toLowerCase() === lojaNorm.toLowerCase(),
      );
      if (jaAtiva) {
        setStartError(
          `Já existe uma contagem em andamento para "${lojaNorm}". Use Continuar nessa contagem ou escolha outra loja.`,
        );
        return;
      }

      try {
        const insumosAtualizados = await refetch();
        const sessoesIniciais = construirSessoes(
          insumosAtualizados ?? produtos,
          config,
          productOrder,
        );
        // forceNew=false: sem ativa para esta loja (já validado acima) → cria nova
        const session = await iniciarContagem(
          sessoesIniciais,
          'Gerente',
          false,
          lojaNorm,
        );
        await flushPendingSavesAsync();
        router.push(`/estoque/contagem/${session.id}`);
      } catch {
        setStartError(
          'Não foi possível iniciar a contagem. Verifique se a loja está permitida para o seu usuário.',
        );
      }
    },
    [
      sessions,
      refetch,
      produtos,
      config,
      productOrder,
      iniciarContagem,
      flushPendingSavesAsync,
      router,
    ],
  );

  const abrirSelecaoLoja = async () => {
    setStartError(null);
    if (access?.lojaNaoConfigurada) {
      setStartError(
        'Loja não configurada. Peça ao administrador para definir a loja deste usuário.',
      );
      return;
    }

    const todas = access?.lojas ?? [];
    if (todas.length === 0) {
      setStartError(
        'Nenhuma loja permitida para o seu usuário. Peça ao administrador para conferir o perfil no RH.',
      );
      return;
    }

    // Só oferece lojas que ainda não têm contagem em andamento
    if (lojasDisponiveisParaNova.length === 0) {
      setStartError(
        'Todas as lojas permitidas já têm contagem em andamento. Conclua ou continue uma delas.',
      );
      return;
    }

    if (lojasDisponiveisParaNova.length === 1) {
      await handleIniciarComLoja(lojasDisponiveisParaNova[0]!.nome);
      return;
    }

    setShowLojaModal(true);
  };

  const handleRetomar = async (sessionId: string) => {
    const insumosAtualizados = await refetch();
    const catalogo = construirSessoes(
      insumosAtualizados ?? produtos,
      config,
      productOrder,
    );
    retomarContagem(sessionId, catalogo);
    await flushPendingSavesAsync();
    router.push(`/estoque/contagem/${sessionId}`);
  };

  if (!hydrated || !configHydrated) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-muted-foreground">Carregando…</p>
      </div>
    );
  }

  if (access?.lojaNaoConfigurada) {
    return (
      <div className="px-6 py-6 md:px-8 space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">Estoque</h1>
        <p className="text-sm text-muted-foreground">
          Loja não configurada. Peça ao administrador para definir a loja deste
          usuário no RH.
        </p>
      </div>
    );
  }

  return (
    <div className="relative">
      {(accessError || startError) && (
        <div className="mx-6 mt-4 md:mx-8 rounded-md border border-border bg-card px-4 py-3 text-sm text-foreground">
          {startError || accessError}
        </div>
      )}

      {showLojaModal && (
        <div className="fixed inset-0 bg-black/70 flex items-end sm:items-center justify-center z-50 p-4">
          <div className="bg-card border border-border rounded-2xl w-full max-w-sm shadow-2xl">
            <div className="px-5 pt-5 pb-3 border-b border-border">
              <h3 className="text-base font-semibold text-foreground">
                Qual loja está sendo contada?
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Lojas com contagem em andamento não aparecem aqui
              </p>
            </div>
            <div className="p-3 space-y-1.5 max-h-72 overflow-y-auto">
              {lojasDisponiveisParaNova.length > 0 ? (
                lojasDisponiveisParaNova.map((loja) => (
                  <Button
                    key={loja.slug}
                    type="button"
                    variant="ghost"
                    onClick={() => handleIniciarComLoja(loja.nome)}
                    className="h-auto w-full justify-start px-4 py-3 text-sm font-medium text-foreground"
                  >
                    {loja.nome}
                  </Button>
                ))
              ) : (
                <p className="text-sm text-muted-foreground text-left py-4 px-1">
                  Nenhuma outra loja disponível para nova contagem
                </p>
              )}
            </div>
            <div className="px-3 pb-3 pt-1 border-t border-border">
              <Button
                type="button"
                variant="ghost"
                className="w-full text-muted-foreground"
                onClick={() => setShowLojaModal(false)}
              >
                Cancelar
              </Button>
            </div>
          </div>
        </div>
      )}

      <HomeScreen
        sessions={sessions}
        onIniciar={abrirSelecaoLoja}
        onRetomar={handleRetomar}
        onExcluir={excluirContagem}
        podeIniciarOutra={lojasDisponiveisParaNova.length > 0}
      />
    </div>
  );
}
