'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { normalizarNomeInsumo } from '@/lib/estoque-nome';
import type { StockSession, StockCategory, StockItem } from '../types';

export type { StockCategory };
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** Colapsa itens com o mesmo nome na sessão (ex.: triplicados por loja). */
function dedupeItensPorNome(itens: StockItem[]): StockItem[] {
  const byNome = new Map<string, StockItem>();
  for (const item of itens) {
    const key = normalizarNomeInsumo(item.nome);
    const prev = byNome.get(key);
    if (!prev) {
      byNome.set(key, item);
      continue;
    }
    // Prefere o que já tem quantidade contada
    if (prev.quantidadeContada === null && item.quantidadeContada !== null) {
      byNome.set(key, item);
    }
  }
  return Array.from(byNome.values());
}

// ── Helpers de API ─────────────────────────────────────────────────────────────

async function apiGet(): Promise<StockSession[]> {
  const res = await fetch('/api/estoque/contagens');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function apiPost(sessoes: StockCategory[], criadoPor: string, lojaNome?: string): Promise<StockSession> {
  const res = await fetch('/api/estoque/contagens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessoes, criadoPor, lojaNome }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function apiPatch(
  id: string,
  patch: { sessoes?: StockCategory[]; status?: string },
  keepalive = false,
): Promise<void> {
  const res = await fetch(`/api/estoque/contagens/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    keepalive,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

async function apiDelete(id: string): Promise<void> {
  await fetch(`/api/estoque/contagens/${id}`, { method: 'DELETE' });
}

/**
 * Sincroniza o snapshot da contagem com o catálogo atual:
 * - remove itens excluídos/desabilitados
 * - adiciona itens novos
 * - colapsa duplicatas de nome
 * Preserva quantidades já contadas nos itens que permanecem.
 */
export function mesclarCatalogoNasSessoes(
  atuais: StockCategory[],
  catalogo: StockCategory[],
): { sessoes: StockCategory[]; changed: boolean } {
  let changed = false;

  // 1) Colapsa triplicatas de nome já gravadas no snapshot
  let result: StockCategory[] = atuais.map(c => {
    const itens = dedupeItensPorNome(c.itens);
    if (itens.length !== c.itens.length) changed = true;
    return { ...c, itens };
  });

  const catalogIds = new Set(catalogo.flatMap(c => c.itens.map(i => i.insumoId)));
  const catalogNomes = new Set(
    catalogo.flatMap(c => c.itens.map(i => normalizarNomeInsumo(i.nome))),
  );

  // 2) Remove da contagem o que não está mais no catálogo (delete / desativado)
  result = result
    .map(cat => {
      const itens = cat.itens.filter(
        i =>
          catalogIds.has(i.insumoId) ||
          catalogNomes.has(normalizarNomeInsumo(i.nome)),
      );
      if (itens.length !== cat.itens.length) changed = true;
      return { ...cat, itens };
    })
    .filter(cat => {
      if (cat.itens.length === 0) {
        changed = true;
        return false;
      }
      return true;
    });

  // 3) Inclui produtos novos do catálogo
  const presentesIds = new Set(result.flatMap(c => c.itens.map(i => i.insumoId)));
  const presentesNomes = new Set(
    result.flatMap(c => c.itens.map(i => normalizarNomeInsumo(i.nome))),
  );

  for (const catCatalogo of catalogo) {
    const novos = catCatalogo.itens
      .filter(
        i =>
          !presentesIds.has(i.insumoId) &&
          !presentesNomes.has(normalizarNomeInsumo(i.nome)),
      )
      .map(i => ({ ...i, quantidadeContada: null as number | null }));

    if (novos.length === 0) continue;

    const idx = result.findIndex(c => c.id === catCatalogo.id);
    if (idx === -1) {
      result.push({
        ...catCatalogo,
        status: 'pendente',
        itens: novos,
      });
    } else {
      const cat = result[idx];
      result[idx] = {
        ...cat,
        itens: [...cat.itens, ...novos],
        status: cat.status === 'concluida' ? 'pendente' : cat.status,
      };
    }

    for (const i of novos) {
      presentesIds.add(i.insumoId);
      presentesNomes.add(normalizarNomeInsumo(i.nome));
    }
    changed = true;
  }

  return { sessoes: result, changed };
}

// ── Hook ───────────────────────────────────────────────────────────────────────

export function useStockSession() {
  const [sessions, setSessions] = useState<StockSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');

  // Fila de salvamento: armazena apenas o estado mais recente por sessão.
  // Descarta estados intermediários — só o último importa.
  const pendingSave = useRef<Map<string, { sessoes?: StockCategory[]; status?: string }>>(new Map());
  // Conjunto de sessões com loop de drain em execução
  const savingIds = useRef<Set<string>>(new Set());
  // Timer para resetar o status "salvo" para "idle"
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Fila sequencial de saves ────────────────────────────────────────────────
  const scheduleSave = useCallback(
    (sessionId: string, patch: { sessoes?: StockCategory[]; status?: string }) => {
      // Sobrescreve qualquer estado pendente — apenas o mais recente é enviado
      pendingSave.current.set(sessionId, patch);

      // Se já há um drain em andamento para esta sessão, ele vai pegar o novo estado
      if (savingIds.current.has(sessionId)) return;

      const drain = async () => {
        savingIds.current.add(sessionId);

        // Cancela timer de "salvo" para não sobrepor o status "salvando"
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        setSaveStatus('saving');

        while (pendingSave.current.has(sessionId)) {
          const next = pendingSave.current.get(sessionId)!;
          pendingSave.current.delete(sessionId);

          try {
            await apiPatch(sessionId, next);
            // Só mostra "salvo" se não há mais nada na fila
            if (!pendingSave.current.has(sessionId)) {
              setSaveStatus('saved');
              savedTimerRef.current = setTimeout(() => setSaveStatus('idle'), 2500);
            }
          } catch {
            setSaveStatus('error');
            // Uma tentativa de retry após 2 segundos
            await new Promise(r => setTimeout(r, 2000));
            try {
              await apiPatch(sessionId, next);
              if (!pendingSave.current.has(sessionId)) {
                setSaveStatus('saved');
                savedTimerRef.current = setTimeout(() => setSaveStatus('idle'), 2500);
              }
            } catch (err) {
              console.error('[Estoque] Falha definitiva ao salvar contagem:', err);
              setSaveStatus('error');
            }
          }
        }

        savingIds.current.delete(sessionId);
      };

      drain();
    },
    [],
  );

  // Flush keepalive (unload / visibility / unmount) — browser tenta enviar mesmo ao sair
  const flushPendingSaves = useCallback(() => {
    for (const [id, patch] of pendingSave.current.entries()) {
      fetch(`/api/estoque/contagens/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
        keepalive: true,
      }).catch(() => {});
    }
    pendingSave.current.clear();
  }, []);

  // Flush aguardável antes de navegar (Continuar / Salvar e sair / trocar de rota)
  const flushPendingSavesAsync = useCallback(async () => {
    const entries = Array.from(pendingSave.current.entries());
    pendingSave.current.clear();
    for (const [id, patch] of entries) {
      try {
        await apiPatch(id, patch, true);
      } catch (err) {
        console.error('[Estoque] Falha ao flush da fila de salvamento:', err);
      }
    }
  }, []);

  // ── Flush garantido ao sair/minimizar / desmontar ──────────────────────────
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPendingSaves();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', flushPendingSaves);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', flushPendingSaves);
      flushPendingSaves();
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, [flushPendingSaves]);

  // Carrega sessões do banco ao montar (activeSessionId fica a cargo da rota de contagem)
  useEffect(() => {
    apiGet()
      .then(data => {
        setSessions(data);
      })
      .catch(err => console.error('[Estoque] Falha ao carregar contagens:', err))
      .finally(() => setHydrated(true));
  }, []);

  const activeSession = sessions.find(s => s.id === activeSessionId) ?? null;

  // ── Criar nova contagem ────────────────────────────────────────────────────
  // Uma contagem ativa por loja: se já existir para a mesma loja e forceNew=false,
  // retoma a existente (Continuar). forceNew=true apaga a antiga e cria outra.
  // Lojas diferentes podem ter várias contagens em_andamento ao mesmo tempo.
  const iniciarContagem = useCallback(
    async (sessoesIniciais?: StockCategory[], gerente = 'Gerente', forceNew = false, lojaNome?: string): Promise<StockSession> => {
      const lojaKey =
        typeof lojaNome === 'string' && lojaNome.trim()
          ? lojaNome.trim().toLowerCase()
          : null;

      const existente = sessions.find((s) => {
        if (s.status !== 'em_andamento') return false;
        const sKey =
          typeof s.lojaNome === 'string' && s.lojaNome.trim()
            ? s.lojaNome.trim().toLowerCase()
            : null;
        return sKey === lojaKey;
      });

      if (existente && !forceNew) {
        // Contagem em andamento na mesma loja: sincroniza catálogo no snapshot
        const { sessoes, changed } = mesclarCatalogoNasSessoes(
          existente.sessoes,
          sessoesIniciais ?? [],
        );
        if (changed) {
          const updated = { ...existente, sessoes };
          setSessions(prev => prev.map(s => (s.id === existente.id ? updated : s)));
          scheduleSave(existente.id, { sessoes });
          setActiveSessionId(existente.id);
          return updated;
        }
        setActiveSessionId(existente.id);
        return existente;
      }

      if (existente && forceNew) {
        await apiDelete(existente.id);
        setSessions(prev => prev.filter(s => s.id !== existente.id));
      }

      const nova = await apiPost(sessoesIniciais ?? [], gerente, lojaNome);
      setSessions(prev => [nova, ...prev]);
      setActiveSessionId(nova.id);
      return nova;
    },
    [sessions, scheduleSave],
  );

  // ── Retomar contagem existente ─────────────────────────────────────────────
  const retomarContagem = useCallback(
    (sessionId: string, catalogo?: StockCategory[]) => {
      // catalogo definido (mesmo vazio) = sincronizar com a lista atual de produtos
      if (catalogo) {
        setSessions(prev => {
          const session = prev.find(s => s.id === sessionId);
          if (!session || session.status !== 'em_andamento') return prev;
          const { sessoes, changed } = mesclarCatalogoNasSessoes(session.sessoes, catalogo);
          if (!changed) return prev;
          scheduleSave(sessionId, { sessoes });
          return prev.map(s => (s.id === sessionId ? { ...s, sessoes } : s));
        });
      }
      setActiveSessionId(sessionId);
    },
    [scheduleSave],
  );

  // ── Fechar sessão ativa (sem concluir) ────────────────────────────────────
  const fecharContagem = useCallback(() => {
    setActiveSessionId(null);
  }, []);

  // ── Mutação + agendamento na fila ─────────────────────────────────────────
  const mutarSessaoAtiva = useCallback(
    (mutate: (s: StockSession) => StockSession) => {
      setSessions(prev => {
        const session = prev.find(s => s.id === activeSessionId);
        if (!session) return prev;
        const updated = mutate(session);
        scheduleSave(updated.id, { sessoes: updated.sessoes, status: updated.status });
        return prev.map(s => (s.id === activeSessionId ? updated : s));
      });
    },
    [activeSessionId, scheduleSave],
  );

  // ── Atualizar quantidade de um item ───────────────────────────────────────
  const atualizarQuantidade = useCallback(
    (categoriaId: string, insumoId: string, quantidade: number | null) => {
      mutarSessaoAtiva(s => ({
        ...s,
        sessoes: s.sessoes.map(cat =>
          cat.id !== categoriaId ? cat : {
            ...cat,
            itens: cat.itens.map((item: StockItem) =>
              item.insumoId !== insumoId ? item : { ...item, quantidadeContada: quantidade },
            ),
          },
        ),
      }));
    },
    [mutarSessaoAtiva],
  );

  // ── Atualizar observação de um item ──────────────────────────────────────
  const atualizarObservacao = useCallback(
    (categoriaId: string, insumoId: string, observacao: string) => {
      mutarSessaoAtiva(s => ({
        ...s,
        sessoes: s.sessoes.map(cat =>
          cat.id !== categoriaId ? cat : {
            ...cat,
            itens: cat.itens.map((item: StockItem) =>
              item.insumoId !== insumoId ? item : { ...item, observacao },
            ),
          },
        ),
      }));
    },
    [mutarSessaoAtiva],
  );

  // ── Concluir categoria ────────────────────────────────────────────────────
  const concluirCategoria = useCallback(
    (categoriaId: string) => {
      mutarSessaoAtiva(s => ({
        ...s,
        sessoes: s.sessoes.map(cat =>
          cat.id !== categoriaId ? cat : { ...cat, status: 'concluida' as const },
        ),
      }));
    },
    [mutarSessaoAtiva],
  );

  // ── Reabrir categoria ─────────────────────────────────────────────────────
  const reabrirCategoria = useCallback(
    (categoriaId: string) => {
      mutarSessaoAtiva(s => ({
        ...s,
        sessoes: s.sessoes.map(cat =>
          cat.id !== categoriaId ? cat : { ...cat, status: 'pendente' as const },
        ),
      }));
    },
    [mutarSessaoAtiva],
  );

  // ── Finalizar toda a contagem ─────────────────────────────────────────────
  // Inclui sessoes completas no patch para garantir que o estado mais recente
  // seja persistido mesmo que haja saves pendentes na fila
  const finalizarContagem = useCallback(() => {
    if (!activeSessionId) return;
    setSessions(prev => {
      const session = prev.find(s => s.id === activeSessionId);
      if (!session) return prev;
      const updated = { ...session, status: 'concluida' as const };
      scheduleSave(updated.id, { sessoes: updated.sessoes, status: 'concluida' });
      return prev.map(s => (s.id === activeSessionId ? updated : s));
    });
    setActiveSessionId(null);
  }, [activeSessionId, scheduleSave]);

  // ── Excluir contagem ──────────────────────────────────────────────────────
  const excluirContagem = useCallback(
    (sessionId: string) => {
      pendingSave.current.delete(sessionId); // cancela save pendente
      setSessions(prev => prev.filter(s => s.id !== sessionId));
      if (activeSessionId === sessionId) setActiveSessionId(null);
      apiDelete(sessionId).catch(console.error);
    },
    [activeSessionId],
  );

  // ── Estatísticas ──────────────────────────────────────────────────────────
  const calcularProgresso = (session: StockSession) => {
    const total = session.sessoes.length;
    const concluidas = session.sessoes.filter(s => s.status === 'concluida').length;
    return { total, concluidas, percentual: total > 0 ? (concluidas / total) * 100 : 0 };
  };

  const calcularAlertasReposicao = (session: StockSession) =>
    session.sessoes.flatMap(cat =>
      cat.itens
        .filter(
          item =>
            item.quantidadeContada !== null &&
            item.estoqueMinimo !== undefined &&
            item.quantidadeContada < item.estoqueMinimo,
        )
        .map(item => ({ ...item, categoriaNome: cat.nome, categoriaIcone: cat.icone })),
    );

  return {
    sessions,
    activeSession,
    activeSessionId,
    hydrated,
    saveStatus,
    iniciarContagem,
    retomarContagem,
    fecharContagem,
    atualizarQuantidade,
    atualizarObservacao,
    concluirCategoria,
    reabrirCategoria,
    finalizarContagem,
    excluirContagem,
    calcularProgresso,
    calcularAlertasReposicao,
    flushPendingSaves,
    flushPendingSavesAsync,
  };
}
