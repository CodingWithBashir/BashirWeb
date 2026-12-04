<script setup lang="ts">
import { ref } from 'vue';
import { api, formatMs, formatTime, safeHref, type Info, type SearchResponse } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const props = defineProps<{ info: Info }>();

const query = ref('');
const mode = ref(props.info.search.mode);
const page = ref(1);
const loading = ref(false);
const error = ref<string | null>(null);
const response = ref<SearchResponse | null>(null);

async function run(p = 1): Promise<void> {
  if (!query.value.trim()) return;
  loading.value = true;
  error.value = null;
  page.value = p;
  try {
    response.value = await api<SearchResponse>('POST', '/v1/search', { query: query.value, mode: mode.value, page: p, limit: 10 });
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Search</h1>
    <form class="card flex flex-col gap-3 md:flex-row md:items-end" @submit.prevent="run(1)">
      <label class="flex-1">
        <span class="label">Query</span>
        <input v-model="query" class="input" name="query" placeholder='e.g. reservoirs "pumped storage" -diesel site:example.com' required />
      </label>
      <label>
        <span class="label">Mode</span>
        <select v-model="mode" class="input md:w-40" name="mode">
          <option value="local">local index</option>
          <option value="sources">sources</option>
          <option value="hybrid">hybrid</option>
          <option value="live">live</option>
        </select>
      </label>
      <button class="btn" type="submit" :disabled="loading">{{ loading ? 'Searching…' : 'Search' }}</button>
    </form>
    <ErrorBox :error="error" />

    <div v-if="response" class="space-y-3" data-testid="search-results">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
        <span v-if="response.total !== null">{{ response.total }} result{{ response.total === 1 ? '' : 's' }}</span>
        <span v-else>{{ response.results.length }} on this page</span>
        <span>{{ formatMs(response.durationMs) }}</span>
        <span v-if="response.cached">cached response from {{ formatTime(response.generatedAt) }}</span>
        <span v-for="p in response.providers" :key="p.name" class="badge" :class="statusClass(p.status)" :title="p.error">
          {{ p.name }}: {{ p.status }} ({{ p.count }})
        </span>
      </div>
      <p v-for="w in response.warnings" :key="w" class="text-sm text-amber-700">{{ w }}</p>

      <ol class="space-y-3">
        <li v-for="r in response.results" :key="r.url" class="card">
          <div class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span class="badge" :class="statusClass(r.source)" data-testid="result-source">{{ r.source }}</span>
            <span>{{ r.domain }}</span>
            <span v-if="r.score !== null" title="Provider score; not comparable across providers">score {{ r.score }}</span>
            <span v-else>no score reported</span>
            <span v-if="r.publishedAt">published {{ r.publishedAt }}</span>
          </div>
          <h2 class="mt-1 font-medium">
            <a v-if="safeHref(r.url)" :href="safeHref(r.url)" target="_blank" rel="noopener noreferrer nofollow" class="text-teal-800 hover:underline">{{
              r.title || r.url
            }}</a>
            <span v-else>{{ r.title || r.url }}</span>
          </h2>
          <p class="mt-1 text-sm break-words text-slate-700">{{ r.snippet }}</p>
          <p class="mt-1 truncate text-xs text-slate-400">{{ r.url }}</p>
        </li>
      </ol>
      <p v-if="!response.results.length" class="text-sm text-slate-500">No results.</p>

      <div v-if="response.results.length" class="flex items-center gap-2">
        <button class="btn-secondary" :disabled="page <= 1 || loading" @click="run(page - 1)">Previous</button>
        <span class="text-sm text-slate-600">Page {{ page }}</span>
        <button
          class="btn-secondary"
          :disabled="loading || response.results.length < response.limit || (response.total !== null && page * response.limit >= response.total)"
          @click="run(page + 1)"
        >
          Next
        </button>
      </div>
    </div>
  </section>
</template>
