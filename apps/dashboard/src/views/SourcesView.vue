<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, type Info, type Health } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const props = defineProps<{ info: Info }>();

const health = ref<Health | null>(null);
const error = ref<string | null>(null);

async function load(): Promise<void> {
  try {
    health.value = await api<Health>('GET', '/health');
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-semibold">Search sources</h1>
      <button class="btn-secondary" @click="load">Refresh</button>
    </div>
    <ErrorBox :error="error" />
    <div class="card">
      <h2 class="mb-1 font-semibold">Configured sources</h2>
      <p class="mb-3 text-sm text-slate-500">
        Default search mode: <strong>{{ props.info.search.mode }}</strong>
      </p>
      <ul v-if="props.info.search.sources.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="s in props.info.search.sources" :key="s.name" class="flex items-center justify-between gap-2 py-1.5">
          <span class="font-medium">{{ s.name }}</span>
          <span class="badge text-xs" :class="statusClass('source')">{{ s.type }}</span>
        </li>
      </ul>
      <p v-else class="text-sm text-slate-500">No external sources configured. Searches use the local index only.</p>
    </div>
    <div v-if="health?.checks?.sources" class="card">
      <h2 class="mb-3 font-semibold">Health</h2>
      <ul class="divide-y divide-slate-100 text-sm">
        <li v-for="s in health.checks.sources" :key="s.name" class="flex items-center justify-between gap-2 py-1.5">
          <span class="font-medium">{{ s.name }}</span>
          <span class="badge text-xs" :class="statusClass('ok')">reachable</span>
        </li>
      </ul>
    </div>
  </section>
</template>
