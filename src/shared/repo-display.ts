/**
 * 仓库名的「展示形态」：只显示 repo 名，去掉 owner 噪音。
 *
 * 为什么要去掉 owner：用户扫推送/H5 时关心的是「这个项目叫什么」，
 * owner 是 GitHub 的组织结构，不是用户决策信息。
 *
 * 但同名必须保留 owner——很多项目都叫 agent / memory / dashboard，
 * 只显示短名会让用户分不清是谁家的。规则：
 *   短名在同一批候选里唯一 → 只显示短名
 *   短名重复 → 这批里所有同名项都显示完整名（owner/repo）
 *
 * 只用于展示。链接、收藏指令、repo_clicks、OG 图 URL 一律用完整 fullName，
 * 去掉 owner 会导致这些环节失效——数据层不动。
 */

export function shortRepoName(fullName: string): string {
  const i = fullName.lastIndexOf('/');
  return i < 0 ? fullName : fullName.slice(i + 1);
}

/**
 * fullNames 是本批次的完整名列表（用于判断同名）。
 * 大小写不敏感——GitHub 仓库名本身不区分大小写。
 */
export function displayRepoName(fullName: string, fullNames: readonly string[]): string {
  const short = shortRepoName(fullName).toLowerCase();
  let count = 0;
  for (const name of fullNames) {
    if (shortRepoName(name).toLowerCase() === short) {
      count += 1;
      if (count > 1) return fullName;
    }
  }
  return fullName.slice(fullName.lastIndexOf('/') + 1);
}
