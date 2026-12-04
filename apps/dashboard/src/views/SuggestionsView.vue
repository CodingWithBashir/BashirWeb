<script setup lang="ts">
import { ref } from 'vue';
import { api, formatTime } from '../api';
import ErrorBox from './ErrorBox.vue';

const prefix = ref('');
const suggestions = ref<string[]>([]);
const error = ref<string | null>(null);
const loading = ref(false);

async function suggest(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    suggestions.value = await api<string[]>('GET', `/v1/search/suggest?prefix=${encodeURIComponent(prefix.value)}&limit=10`);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Search suggestions</h1>
    <div class="card space-y-3">
      <ErrorBox :error="error" />
      <form class="flex gap-2" @submit.prevent="suggest">
        <input v-model="prefix" class="input" placeholder="Type a prefix…" />
        <button class="btn" type="submit" :disabled="loading">{{ loading ? 'Searching…' : 'Suggest' }}</button>
      </form>
      <ul v-if="suggestions.length" class="divide-y divide-slate-100 text-sm" data-testid="suggestions">
        <li v-for="s in suggestions" :key="s" class="py-1.5 font-mono text-sm">{{ s }}</li>
      </ul>
      <p v-else-if="prefix" class="text-sm text-slate-500">No suggestions for “{{ prefix }}”.</p>
      <p v-else class="text-sm text-slate-500">Suggestions come from your recent searches. Start typing to see matches.</p>
    </div>
  </section>
</template>
