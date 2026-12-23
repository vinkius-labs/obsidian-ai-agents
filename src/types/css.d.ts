/* CSS files imported as strings (esbuild text loader inlines their content). */
declare module '*.css' {
	const content: string;
	export default content;
}