<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ApiError, api, setToken, token, type Info } from './api';
import ActivityView from './views/ActivityView.vue';
import AboutView from './views/AboutView.vue';
import CrawlView from './views/CrawlView.vue';
import ExtractView from './views/ExtractView.vue';
import EnginesView from './views/EnginesView.vue';
import HealthView from './views/HealthView.vue';
import IndexView from './views/IndexView.vue';
import InfoView from './views/InfoView.vue';
import JobDetailView from './views/JobDetailView.vue';
import JobsView from './views/JobsView.vue';
import OverviewView from './views/OverviewView.vue';
import PageActionsView from './views/PageActionsView.vue';
import PagesView from './views/PagesView.vue';
import QueueView from './views/QueueView.vue';
import SearchHistoryView from './views/SearchHistoryView.vue';
import SearchView from './views/SearchView.vue';
import SessionDetailView from './views/SessionDetailView.vue';
import SessionsView from './views/SessionsView.vue';
import SecurityView from './views/SecurityView.vue';
import SourcesView from './views/SourcesView.vue';
import SuggestionsView from './views/SuggestionsView.vue';
import ToolRunnerView from './views/ToolRunnerView.vue';
import ToolsView from './views/ToolsView.vue';
import WorkflowsView from './views/WorkflowsView.vue';

// Public asset, resolved relative to the page so the dashboard also works under a sub-path.
const favicon = './favicon.svg';

const tabs = [
  { id: 'overview', label: 'Overview', component: OverviewView },
  { id: 'search', label: 'Search', component: SearchView },
  { id: 'suggestions', label: 'Suggestions', component: SuggestionsView },
  { id: 'search-history', label: 'Search history', component: SearchHistoryView },
  { id: 'extract', label: 'Extract', component: ExtractView },
  { id: 'crawl', label: 'Crawl', component: CrawlView },
  { id: 'workflows', label: 'Workflows', component: WorkflowsView },
  { id: 'jobs', label: 'Jobs', component: JobsView },
  { id: 'job-detail', label: 'Job detail', component: JobDetailView },
  { id: 'sessions', label: 'Sessions', component: SessionsView },
  { id: 'session-detail', label: 'Session detail', component: SessionDetailView },
  { id: 'page-actions', label: 'Page actions', component: PageActionsView },
  { id: 'pages', label: 'Pages', component: PagesView },
  { id: 'tools', label: 'Agent tools', component: ToolsView },
  { id: 'tool-runner', label: 'Tool runner', component: ToolRunnerView },
  { id: 'index', label: 'Index', component: IndexView },
  { id: 'health', label: 'Health', component: HealthView },
  { id: 'info', label: 'Info', component: InfoView },
  { id: 'queue', label: 'Queue', component: QueueView },
  { id: 'engines', label: 'Engines', component: EnginesView },
  { id: 'sources', label: 'Sources', component: SourcesView },
  { id: 'activity', label: 'Activity', component: ActivityView },
  { id: 'security', label: 'Security', component: SecurityView },
  { id: 'about', label: 'About', component: AboutView },
] as const;
type TabId = (typeof tabs)[number]['id'];

const fromHash = (): TabId => {
  const h = location.hash.replace(/^#\/?/, '');
  return (tabs.find((t) => t.id === h)?.id ?? 'overview') as TabId;
};
const active = ref<TabId>(fromHash());
const current = computed(() => tabs.find((t) => t.id === active.value)!.component);
const onHash = () => (active.value = fromHash());
onMounted(() => window.addEventListener('hashchange', onHash));
onUnmounted(() => window.removeEventListener('hashchange', onHash));

// Connection state: the server may run without tokens on loopback, so try without first.
const state = ref<'checking' | 'ready' | 'needs-token' | 'unreachable'>('checking');
const info = ref<Info | null>(null);
const tokenInput = ref('');
const authError = ref<string | null>(null);

async function connect(): Promise<void> {
  state.value = 'checking';
  authError.value = null;
  try {
    info.value = await api<Info>('GET', '/v1/info');
    state.value = 'ready';
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      if (token.value) authError.value = 'The token was rejected by the server.';
      setToken('');
      state.value = 'needs-token';
    } else {
      authError.value = (error as Error).message;
      state.value = 'unreachable';
    }
  }
}

async function signIn(): Promise<void> {
  if (!tokenInput.value.trim()) return;
  setToken(tokenInput.value);
  tokenInput.value = '';
  await connect();
}

function signOut(): void {
  setToken('');
  info.value = null;
  void connect();
}

onMounted(connect);
</script>

<template>
  <div class="min-h-screen">
    <header class="border-b border-slate-200 bg-white">
      <div class="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <div class="flex items-center gap-2">
          <img :src="favicon" alt="" class="h-7 w-7" />
          <span class="font-semibold">BashirWeb</span>
          <span v-if="info" class="text-sm text-slate-500" data-testid="server-version">v{{ info.version }}</span>
        </div>
        <button v-if="state === 'ready' && token" class="btn-secondary" @click="signOut">Sign out</button>
      </div>
      <nav v-if="state === 'ready'" class="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4" aria-label="Sections">
        <a
          v-for="t in tabs"
          :key="t.id"
          :href="`#/${t.id}`"
          class="border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap"
          :class="active === t.id ? 'border-teal-700 text-teal-800' : 'border-transparent text-slate-600 hover:text-slate-900'"
          :aria-current="active === t.id ? 'page' : undefined"
          >{{ t.label }}</a
        >
      </nav>
    </header>

    <main class="mx-auto max-w-6xl px-4 py-6">
      <p v-if="state === 'checking'" class="text-sm text-slate-500">Connecting to the server…</p>

      <form v-else-if="state === 'needs-token'" class="card mx-auto max-w-md space-y-4" @submit.prevent="signIn">
        <div>
          <h1 class="text-lg font-semibold">Sign in</h1>
          <p class="mt-1 text-sm text-slate-600">
            This server requires a bearer token (one of <code>server.tokens</code>). It is kept in this browser tab only.
          </p>
        </div>
        <label class="block">
          <span class="label">Token</span>
          <input v-model="tokenInput" type="password" autocomplete="off" class="input" name="token" required />
        </label>
        <p v-if="authError" role="alert" class="text-sm text-rose-700">{{ authError }}</p>
        <button class="btn w-full" type="submit">Sign in</button>
      </form>

      <div v-else-if="state === 'unreachable'" class="card mx-auto max-w-md space-y-3">
        <h1 class="text-lg font-semibold">Server unreachable</h1>
        <p class="text-sm text-slate-600">{{ authError }}</p>
        <button class="btn" @click="connect">Retry</button>
      </div>

      <KeepAlive v-else>
        <component :is="current" :info="info!" />
      </KeepAlive>
    </main>
  </div>
</template>
