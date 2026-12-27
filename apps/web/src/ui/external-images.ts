import { uiMessages } from './messages';

interface HtmlNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HtmlNode[];
}

function externalUrl(src: string): URL | null {
  try {
    const url = new URL(src, window.location.origin);
    return url.origin === window.location.origin ? null : url;
  } catch {
    return null;
  }
}

function imageAsLink(image: HtmlNode, insideLink: boolean): HtmlNode {
  const src = image.properties?.['src'];
  const url = typeof src === 'string' ? externalUrl(src) : null;
  if (!url) return image;
  const alt = image.properties?.['alt'];
  const name = typeof alt === 'string' ? alt.trim() : '';
  const label = name ? uiMessages.t('markdown.externalImageNamed', { name, host: url.host }) : uiMessages.t('markdown.externalImage', { host: url.host });
  const text: HtmlNode = { type: 'text', value: label };
  return insideLink ? text : { type: 'element', tagName: 'a', properties: { href: url.href }, children: [text] };
}

function replaceImages(node: HtmlNode, insideLink: boolean): void {
  const inLink = insideLink || node.tagName === 'a';
  node.children = node.children?.map((child) => {
    if (child.tagName === 'img') return imageAsLink(child, inLink);
    replaceImages(child, inLink);
    return child;
  });
}

export function externalImagesAsLinks(): (tree: HtmlNode) => void {
  return (tree) => replaceImages(tree, false);
}
