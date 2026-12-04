<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, formatMs, type Info } from '../api';
import ErrorBox from './ErrorBox.vue';

defineProps<{ info: Info }>();

const error = ref<string | null>(null);
onMounted(async () => {
  try {
    await api<Info>('GET', '/v1/info');
  } catch (e) {
    error.value = (e as Error).message;
  }
});
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Server info</h1>
    <ErrorBox :error="error" />
    <div class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Runtime</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Name</dt>
          <dd>{{ info.name }}</dd>
          <dt class="text-slate-500">Version</dt>
          <dd>{{ info.version }}</dd>
        </dl>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Browser engines</h2>
        <ul class="divide-y divide-slate-100 text-sm">
          <li v-for="e in info.engines" :key="e.engine" class="flex justify-between gap-2 py-1.5">
            <span class="font-medium">{{ e.engine }}</span>
            <span class="badge text-xs" :class="e.available ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'">
              {{ e.available ? 'available' : 'not installed' }}
            </span>
          </li>
        </ul>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Search</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Mode</dt>
          <dd>{{ info.search.mode }}</dd>
          <dt class="text-slate-500">Sources</dt>
          <dd>{{ info.search.sources.length ? info.search.sources.map((s) => s.name).join(', ') : 'none (local index only)' }}</dd>
        </dl>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Limits per token</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Sessions</dt>
          <dd class="tabular-nums">{{ info.limits.maxSessionsPerToken }}</dd>
          <dt class="text-slate-500">Jobs</dt>
          <dd class="tabular-nums">{{ info.limits.maxJobsPerToken }}</dd>
          <dt class="text-slate-500">Rate limit</dt>
          <dd class="tabular-nums">{{ info.limits.rateLimit.max }} per {{ formatMs(info.limits.rateLimit.windowMs) }}</dd>
        </dl>
      </div>
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Page actions</h2>
      <p class="mb-2 text-sm text-slate-500">
        {{ info.pageActions.length }} page actions are available. See the <a class="link" href="#/page-actions">Page actions</a> section.
      </p>
      <div class="flex flex-wrap gap-2">
        <span v-for="a in info.pageActions" :key="a" class="badge text-xs">{{ a }}</span>
      </div>
    </div>
  </section>
</template>
