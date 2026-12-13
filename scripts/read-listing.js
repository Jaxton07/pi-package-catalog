// Browser DOM reader: evaluate this function on a rendered pi.dev/packages listing.
() => ({
  url: location.href,
  range: document.querySelector('.packages-count')?.textContent.trim(),
  next: Array.from(document.querySelectorAll('a.pagination-link')).find((link) =>
    link.textContent.trim().startsWith('Next')
  )?.href,
  packages: Array.from(document.querySelectorAll('article[data-package-card="true"]'), (card) => ({
    name: card.dataset.packageName,
    description: card.querySelector('.packages-desc')?.textContent.trim(),
    author: card.querySelector('.packages-meta span')?.textContent.trim(),
    types: card.dataset.packageTypes?.split(/\s+/).filter(Boolean),
    downloads: card.dataset.packageDownloads,
    updatedAt: card.dataset.packageDate,
  })),
})
