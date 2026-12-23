import sanitizeHtml from 'sanitize-html';

/**
 * The only markup a rich text field may keep. Scripts, styles and event handlers are always dropped.
 * The only frame kept is a YouTube video.
 * Photos (`images: true`) are allowed for blog posts only, and only from http(s) or this site's own paths.
 */
const YOUTUBE = /^https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})(?:[?#]|$)/;

export function cleanRichText(html: string | null | undefined, options: { images?: boolean } = {}): string | null {
  if (html == null) return null;
  const clean = sanitizeHtml(html, {
    allowedTags: [
      'p', 'br', 'h2', 'h3', 'h4', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'hr', 'a', 'pre', 'code',
      'iframe',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col',
      ...(options.images ? ['img'] : []),
    ],
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      iframe: ['src', 'title', 'allowfullscreen', 'referrerpolicy', 'loading'],
      code: ['class'],
      th: ['colspan', 'rowspan'],
      td: ['colspan', 'rowspan'],
      img: ['src', 'alt', 'title', 'width', 'height'],
    },
    // Only the language hint the editor adds to a code block, never arbitrary classes.
    allowedClasses: { code: ['language-*'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowProtocolRelative: false,
    // A photo or video whose address was rejected would leave an empty tag behind.
    exclusiveFilter: (frame) => (frame.tag === 'img' || frame.tag === 'iframe') && !frame.attribs.src,
    transformTags: {
      // Every attribute is rebuilt here, so nothing the sender put on the frame survives.
      iframe: (tagName, attribs) => {
        const id = YOUTUBE.exec(attribs.src ?? '')?.[1];
        const video: sanitizeHtml.Attributes = id
          ? {
              src: `https://www.youtube-nocookie.com/embed/${id}`,
              title: 'YouTube video',
              allowfullscreen: 'true',
              referrerpolicy: 'strict-origin-when-cross-origin',
              loading: 'lazy',
            }
          : {};
        return { tagName, attribs: video };
      },
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer nofollow', target: '_blank' }),
    },
  }).trim();
  return clean === '' ? null : clean;
}
