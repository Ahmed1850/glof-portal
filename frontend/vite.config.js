import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: 'react-vendor',
              priority: 30,
              test: /(?:^|[\\/])(react|react-dom|scheduler)(?:[\\/]|$)|vite\/preload-helper/,
            },
            {
              name: 'maplibre',
              priority: 20,
              test: /[\\/]node_modules[\\/](maplibre-gl|@esri[\\/]maplibre-arcgis|@esri[\\/]arcgis-rest-)/,
            },
            {
              name: 'leaflet',
              priority: 20,
              test: /[\\/]node_modules[\\/](leaflet|react-leaflet|@react-leaflet)[\\/]/,
            },
            {
              name: 'recharts',
              priority: 20,
              test: /[\\/]node_modules[\\/]recharts[\\/]/,
            },
            {
              name: 'd3-vendor',
              priority: 20,
              test: /[\\/]node_modules[\\/](victory-vendor|d3-[^\\/]+|recharts-scale|decimal\.js-light|internmap)[\\/]/,
            },
            {
              name: 'jspdf',
              priority: 10,
              test: /[\\/]node_modules[\\/](jspdf|jspdf-autotable)[\\/]/,
            },
            {
              name: 'framer-motion',
              priority: 20,
              test: /[\\/]node_modules[\\/](framer-motion|motion-dom|motion-utils)[\\/]/,
            },
          ],
        },
      },
    },
  },
});
