import { defineConfig, type Plugin } from 'vitest/config';
import ts from 'typescript';

/**
 * Compiles the TypeScript sources with the TypeScript compiler: unlike the default transform, it
 * emits the decorator metadata NestJS (dependency injection) and TypeORM (column types) rely on.
 */
function typescriptWithDecoratorMetadata(): Plugin {
	return {
		name: 'typescript-decorator-metadata',
		enforce: 'pre',
		transform(code, id) {
			if (!/\.ts$/.test(id) || id.includes('/node_modules/')) return null;
			const output = ts.transpileModule(code, {
				fileName: id,
				compilerOptions: {
					module: ts.ModuleKind.ESNext,
					target: ts.ScriptTarget.ES2022,
					experimentalDecorators: true,
					emitDecoratorMetadata: true,
					useDefineForClassFields: false,
					esModuleInterop: true,
					sourceMap: true,
					inlineSources: true,
				},
			});
			return { code: output.outputText, map: output.sourceMapText };
		},
	};
}

export default defineConfig({
	plugins: [typescriptWithDecoratorMetadata()],
	oxc: false,
	test: {
		include: ['src/**/*.spec.ts'],
	},
});
