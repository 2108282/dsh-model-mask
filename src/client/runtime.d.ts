/** ModuleLoader factory 环境声明：require 解析 react 等外部依赖
 *  （非相对 id 由 bundle 的 __localRequire 委托外层 require）。 */
declare function require(id: string): any