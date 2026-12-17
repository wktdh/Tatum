// 作品保存位置：默认走浏览器下载目录；指定文件夹后由本地 Node 服务代写。
// 文件夹选择框由本地服务调起，写入也由本地服务完成，因此不会出现浏览器
// 「允许此网站修改文件？」的权限确认弹窗；文件夹路径持久化在 data/settings.json。

const LOCAL_HEADERS = { 'X-Tatum-Local': '1' };

async function parse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const err = new Error(data?.error || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.code = data?.code || '';
    throw err;
  }
  return data;
}

export function isSupported() {
  return typeof window !== 'undefined';
}

/** 当前已设置的保存文件夹：{ supported, dir, name, exists } */
export async function getSaveFolder() {
  return parse(await fetch('/api/save-folder', { headers: LOCAL_HEADERS }));
}

/**
 * 让本地服务弹出系统文件夹选择框。
 * 返回 { dir, name }；用户取消返回 { canceled: true }。
 */
export async function pickDirectory() {
  return parse(
    await fetch('/api/save-folder/pick', {
      method: 'POST',
      headers: LOCAL_HEADERS,
    })
  );
}

/** 恢复默认：清掉服务端记录的保存文件夹 */
export async function resetDirectory() {
  return parse(
    await fetch('/api/save-folder/reset', {
      method: 'POST',
      headers: LOCAL_HEADERS,
    })
  );
}

/** 把 Blob 交给本地服务写入已指定的文件夹，返回 { name, dir } */
export async function saveBlob(filename, blob) {
  return parse(
    await fetch('/api/save-file', {
      method: 'POST',
      headers: {
        ...LOCAL_HEADERS,
        'Content-Type': 'application/octet-stream',
        'X-Tatum-File-Name': encodeURIComponent(filename),
      },
      body: blob,
    })
  );
}
