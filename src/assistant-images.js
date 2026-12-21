(() => {
  // DeepSeek accepts up to 8192 px per side. Page a long receipt in reading order
  // so that transaction text keeps its resolution and each pixel appears once.
  const edge = 8192,
    maxPages = 6,
    maxBytes = 6 * 1024 * 1024;
  async function prepare(images) {
    const result = [];
    for (const url of images) {
      const img = new Image();
      img.src = url;
      try {
        await img.decode();
      } catch {
        throw Error(
          "有一张截图无法读取，请将它重新保存为 PNG 或 JPEG 后添加。",
        );
      }
      const columns = Math.ceil(img.naturalWidth / edge);
      const rows = Math.ceil(img.naturalHeight / edge);
      if (result.length + columns * rows > maxPages)
        throw Error(
          "截图按尺寸分页后超过 6 页。请减少本次附件，或将长截图裁成几段分次发送。",
        );
      if (columns * rows === 1) {
        result.push(url);
        continue;
      }
      const canvas = document.createElement("canvas");
      try {
        for (let row = 0; row < rows; row++) {
          const top = Math.floor((row * img.naturalHeight) / rows);
          const height =
            Math.floor(((row + 1) * img.naturalHeight) / rows) - top;
          for (let col = 0; col < columns; col++) {
            const left = Math.floor((col * img.naturalWidth) / columns);
            const width =
              Math.floor(((col + 1) * img.naturalWidth) / columns) - left;
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw Error("无法处理这张长截图，请裁成几段后重试。");
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, left, top, width, height, 0, 0, width, height);
            let page = canvas.toDataURL("image/png");
            if (page.length > (4 * maxBytes) / 3 + 30)
              page = canvas.toDataURL("image/jpeg", 0.92);
            if (
              !page.startsWith("data:image/") ||
              page.length > (4 * maxBytes) / 3 + 30
            )
              throw Error("长截图分页后仍然过大，请裁成较小的区域分次发送。");
            result.push(page);
          }
        }
      } finally {
        canvas.width = canvas.height = 1;
      }
    }
    return result;
  }
  window.ledgerImages = { prepare };
})();
