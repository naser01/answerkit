<?php
/**
 * A post's HTML as Markdown: headings, paragraphs, lists, quotes, code,
 * tables, links, images and emphasis kept; scripts, styles, forms and
 * embeds left out. Without PHP's DOM extension, the plain text.
 */

defined( 'ABSPATH' ) || exit;

function answerkit_llms_markdown( $html ) {
	$html = trim( (string) $html );
	if ( '' === $html ) {
		return '';
	}
	if ( ! class_exists( 'DOMDocument' ) ) {
		return trim( html_entity_decode( wp_strip_all_tags( $html ), ENT_QUOTES, 'UTF-8' ) );
	}
	$document = new DOMDocument();
	$previous = libxml_use_internal_errors( true );
	$document->loadHTML( '<?xml encoding="utf-8"?><div>' . $html . '</div>', LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD );
	libxml_clear_errors();
	libxml_use_internal_errors( $previous );
	$root = null;
	foreach ( $document->childNodes as $node ) {
		if ( $node instanceof DOMElement ) {
			$root = $node;
			break;
		}
	}
	if ( ! $root ) {
		return '';
	}
	$text = answerkit_llms_blocks( $root );
	$text = preg_replace( "/[ \t]+\n/", "\n", $text );
	return trim( preg_replace( "/\n{3,}/", "\n\n", $text ) );
}

/** Elements that are never text for a reader. */
function answerkit_llms_skipped( $name ) {
	return in_array( $name, array( 'script', 'style', 'noscript', 'iframe', 'form', 'button', 'input', 'select', 'textarea', 'svg', 'template', 'object', 'embed', 'video', 'audio', 'canvas' ), true );
}

/** Block-level Markdown for an element's children. */
function answerkit_llms_blocks( DOMNode $parent ) {
	$out    = '';
	$inline = '';
	$flush  = function () use ( &$out, &$inline ) {
		$text = trim( preg_replace( '/[ \t\r\n]+/u', ' ', $inline ) );
		if ( '' !== $text ) {
			$out .= "\n\n" . $text . "\n\n";
		}
		$inline = '';
	};
	foreach ( $parent->childNodes as $node ) {
		if ( $node instanceof DOMText ) {
			$inline .= $node->nodeValue;
			continue;
		}
		if ( ! $node instanceof DOMElement ) {
			continue;
		}
		$name = strtolower( $node->nodeName );
		if ( answerkit_llms_skipped( $name ) ) {
			continue;
		}
		if ( preg_match( '/^h([1-6])$/', $name, $level ) ) {
			$flush();
			$out .= "\n\n" . str_repeat( '#', (int) $level[1] ) . ' ' . answerkit_llms_inline_text( $node ) . "\n\n";
		} elseif ( 'p' === $name ) {
			$flush();
			$text = answerkit_llms_inline_text( $node );
			if ( '' !== $text ) {
				$out .= "\n\n" . $text . "\n\n";
			}
		} elseif ( 'ul' === $name || 'ol' === $name ) {
			$flush();
			$out .= "\n\n" . answerkit_llms_list( $node, 0 ) . "\n\n";
		} elseif ( 'blockquote' === $name ) {
			$flush();
			$quoted = trim( answerkit_llms_blocks( $node ) );
			$out   .= "\n\n" . preg_replace( '/^/m', '> ', $quoted ) . "\n\n";
		} elseif ( 'pre' === $name ) {
			$flush();
			$out .= "\n\n```\n" . rtrim( $node->textContent ) . "\n```\n\n";
		} elseif ( 'table' === $name ) {
			$flush();
			$out .= "\n\n" . answerkit_llms_table( $node ) . "\n\n";
		} elseif ( 'hr' === $name ) {
			$flush();
			$out .= "\n\n---\n\n";
		} elseif ( 'br' === $name ) {
			$inline .= "\n";
		} elseif ( in_array( $name, array( 'div', 'section', 'article', 'figure', 'figcaption', 'header', 'footer', 'main', 'aside', 'details', 'summary', 'dl', 'dt', 'dd', 'center' ), true ) ) {
			$flush();
			$out .= answerkit_llms_blocks( $node );
		} else {
			$inline .= answerkit_llms_inline( $node );
		}
	}
	$flush();
	return $out;
}

/** An element's text as inline Markdown, on one line. */
function answerkit_llms_inline_text( DOMNode $node ) {
	$text = '';
	foreach ( $node->childNodes as $child ) {
		$text .= $child instanceof DOMText ? $child->nodeValue : ( $child instanceof DOMElement ? answerkit_llms_inline( $child ) : '' );
	}
	return trim( preg_replace( '/[ \t\r\n]+/u', ' ', $text ) );
}

function answerkit_llms_inline( DOMElement $node ) {
	$name = strtolower( $node->nodeName );
	if ( answerkit_llms_skipped( $name ) ) {
		return '';
	}
	switch ( $name ) {
		case 'a':
			$text = answerkit_llms_inline_text( $node );
			$href = $node->getAttribute( 'href' );
			return '' === $href || 0 === strpos( $href, '#' ) || 0 === stripos( $href, 'javascript:' ) ? $text : '[' . str_replace( array( '[', ']' ), array( '(', ')' ), $text ) . '](' . $href . ')';
		case 'strong':
		case 'b':
			$text = answerkit_llms_inline_text( $node );
			return '' === $text ? '' : '**' . $text . '**';
		case 'em':
		case 'i':
			$text = answerkit_llms_inline_text( $node );
			return '' === $text ? '' : '*' . $text . '*';
		case 'code':
			return '`' . $node->textContent . '`';
		case 'img':
			$src = $node->getAttribute( 'src' );
			return '' === $src ? '' : '![' . str_replace( array( '[', ']' ), '', $node->getAttribute( 'alt' ) ) . '](' . $src . ')';
		case 'br':
			return ' ';
		default:
			return answerkit_llms_inline_text( $node );
	}
}

function answerkit_llms_list( DOMElement $list, $depth ) {
	$lines  = array();
	$number = 1;
	foreach ( $list->childNodes as $item ) {
		if ( ! $item instanceof DOMElement || 'li' !== strtolower( $item->nodeName ) ) {
			continue;
		}
		$text   = '';
		$nested = array();
		foreach ( $item->childNodes as $child ) {
			if ( $child instanceof DOMElement && in_array( strtolower( $child->nodeName ), array( 'ul', 'ol' ), true ) ) {
				$nested[] = answerkit_llms_list( $child, $depth + 1 );
			} elseif ( $child instanceof DOMElement && 'p' === strtolower( $child->nodeName ) ) {
				$text .= ' ' . answerkit_llms_inline_text( $child );
			} elseif ( $child instanceof DOMText ) {
				$text .= $child->nodeValue;
			} elseif ( $child instanceof DOMElement ) {
				$text .= answerkit_llms_inline( $child );
			}
		}
		$marker  = 'ol' === strtolower( $list->nodeName ) ? ( $number++ ) . '.' : '-';
		$lines[] = str_repeat( '  ', $depth ) . $marker . ' ' . trim( preg_replace( '/[ \t\r\n]+/u', ' ', $text ) );
		foreach ( $nested as $block ) {
			$lines[] = $block;
		}
	}
	return implode( "\n", $lines );
}

function answerkit_llms_table( DOMElement $table ) {
	$rows = array();
	foreach ( $table->getElementsByTagName( 'tr' ) as $row ) {
		$cells = array();
		foreach ( $row->childNodes as $cell ) {
			if ( $cell instanceof DOMElement && in_array( strtolower( $cell->nodeName ), array( 'td', 'th' ), true ) ) {
				$cells[] = str_replace( '|', '\\|', answerkit_llms_inline_text( $cell ) );
			}
		}
		if ( $cells ) {
			$rows[] = $cells;
		}
	}
	if ( ! $rows ) {
		return '';
	}
	$width = max( array_map( 'count', $rows ) );
	$lines = array();
	foreach ( $rows as $index => $cells ) {
		$cells   = array_pad( $cells, $width, '' );
		$lines[] = '| ' . implode( ' | ', $cells ) . ' |';
		if ( 0 === $index ) {
			$lines[] = '|' . str_repeat( ' --- |', $width );
		}
	}
	return implode( "\n", $lines );
}
