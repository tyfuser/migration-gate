import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({base:'./',build:{rollupOptions:{input:{
  app:fileURLToPath(new URL('./index.html',import.meta.url)),
  film:fileURLToPath(new URL('./film.html',import.meta.url)),
}}}});
