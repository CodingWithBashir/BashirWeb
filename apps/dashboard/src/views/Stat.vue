<script setup lang="ts">
defineProps<{ label: string; value: string | number; hint?: string }>();
</script>

<template>
  <div class="card">
    <div class="label">{{ label }}</div>
    <div class="text-2xl font-semibold tabular-nums" :data-stat="label">{{ value }}</div>
    <div v-if="hint" class="mt-1 truncate text-xs text-slate-500" :title="hint">{{ hint }}</div>
  </div>
</template>
