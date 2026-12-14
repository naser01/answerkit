<?php
/**
 * Plugin Name:       Answerkit llms.txt
 * Plugin URI:        https://github.com/naser01/answerkit/tree/main/wordpress/answerkit-llms
 * Description:       Serves llms.txt, llms-full.txt and a Markdown copy of every post and page from the site's live content, so a new post is listed the moment it's published. Answerkit sends the part only it knows (the summary, the facts, the key pages) through the site's REST API.
 * Version:           1.0.0
 * Requires at least: 6.0
 * Requires PHP:      7.4
 * Author:            Answerkit
 * License:           MIT
 * License URI:       https://opensource.org/licenses/MIT
 * Text Domain:       answerkit-llms
 *
 * It keeps one option (answerkit_llms), deleted when the plugin is
 * deleted; it adds no tables, no rewrite rules and no scheduled tasks.
 */

defined( 'ABSPATH' ) || exit;

define( 'ANSWERKIT_LLMS_VERSION', '1.0.0' );
define( 'ANSWERKIT_LLMS_OPTION', 'answerkit_llms' );

require_once __DIR__ . '/includes/markdown.php';

/* ---------- The kit's part ---------- */

/** What Answerkit sent: its part of llms.txt (decoded), its key pages' text for llms-full.txt, and when. */
function answerkit_llms_stored() {
	$stored = get_option( ANSWERKIT_LLMS_OPTION, array() );
	return is_array( $stored ) ? $stored : array();
}

/** The kit's part, or what the site itself says until Answerkit has sent it. */
function answerkit_llms_kit() {
	$stored = answerkit_llms_stored();
	if ( isset( $stored['kit'] ) && is_array( $stored['kit'] ) && ! empty( $stored['kit']['name'] ) ) {
		return $stored['kit'];
	}
	return array(
		'name'        => get_bloginfo( 'name' ),
		'summary'     => get_bloginfo( 'description' ),
		'details'     => array(),
		'sections'    => array(),
		'collections' => array(
			array( 'postType' => 'post', 'section' => 'Articles', 'limit' => 15 ),
			array( 'postType' => 'page', 'section' => 'Pages', 'limit' => 30 ),
		),
	);
}

/** Another plugin that makes llms.txt here, by name; null when there's none. */
function answerkit_llms_other_maker() {
	$yoast = get_option( 'wpseo' );
	if ( is_array( $yoast ) && ! empty( $yoast['enable_llms_txt'] ) ) {
		return 'Yoast SEO';
	}
	$modules = get_option( 'rank_math_modules' );
	if ( is_array( $modules ) && in_array( 'llms-txt', $modules, true ) ) {
		return 'Rank Math';
	}
	return apply_filters( 'answerkit_llms_other_maker', null );
}

/* ---------- The files ---------- */

function answerkit_llms_line( $text ) {
	return trim( preg_replace( '/\s+/u', ' ', wp_strip_all_tags( (string) $text ) ) );
}

function answerkit_llms_clip( $text, $max ) {
	$clean = answerkit_llms_line( $text );
	if ( mb_strlen( $clean ) <= $max ) {
		return $clean;
	}
	$cut = mb_substr( $clean, 0, $max );
	if ( preg_match( '/^(.*[.!?])\s/u', $cut, $sentence ) && mb_strlen( $sentence[1] ) >= $max * 0.5 ) {
		return $sentence[1];
	}
	return rtrim( preg_replace( '/\s+\S*$/u', '', $cut ), ",;: \t" ) . '…';
}

/** A link line: "- [name](address): note". */
function answerkit_llms_link( $name, $url, $note ) {
	$name = str_replace( array( '[', ']' ), array( '(', ')' ), answerkit_llms_line( $name ) );
	$note = answerkit_llms_line( $note );
	return '- [' . $name . '](' . $url . ')' . ( '' !== $note ? ': ' . $note : '' );
}

/** Published, public entries of a post type, newest first (pages in menu order). */
function answerkit_llms_entries( $post_type, $limit ) {
	if ( ! post_type_exists( $post_type ) || ! is_post_type_viewable( $post_type ) ) {
		return array();
	}
	$query = new WP_Query(
		array(
			'post_type'           => $post_type,
			'post_status'         => 'publish',
			'has_password'        => false,
			'posts_per_page'      => $limit,
			'orderby'             => 'page' === $post_type ? array( 'menu_order' => 'ASC', 'title' => 'ASC' ) : array( 'date' => 'DESC' ),
			'ignore_sticky_posts' => true,
			'no_found_rows'       => true,
		)
	);
	return $query->posts;
}

/** A post's note: its excerpt as written, else nothing (the opening of a post is not a description). */
function answerkit_llms_note( $post ) {
	return has_excerpt( $post ) ? answerkit_llms_clip( $post->post_excerpt, 200 ) : '';
}

function answerkit_llms_key( $url ) {
	$parts = wp_parse_url( $url );
	if ( empty( $parts['host'] ) ) {
		return untrailingslashit( (string) $url );
	}
	return strtolower( preg_replace( '/^www\./', '', $parts['host'] ) ) . untrailingslashit( isset( $parts['path'] ) ? $parts['path'] : '/' );
}

/** llms.txt: the kit's title, summary, facts and sections, with the site's posts in their section, newest first. */
function answerkit_llms_text() {
	$kit      = answerkit_llms_kit();
	$sections = array();
	$listed   = array();
	foreach ( isset( $kit['sections'] ) && is_array( $kit['sections'] ) ? $kit['sections'] : array() as $section ) {
		$lines = array();
		foreach ( isset( $section['links'] ) && is_array( $section['links'] ) ? $section['links'] : array() as $link ) {
			if ( empty( $link['url'] ) ) {
				continue;
			}
			$listed[ answerkit_llms_key( $link['url'] ) ] = true;
			$lines[]                                    = answerkit_llms_link( isset( $link['name'] ) ? $link['name'] : $link['url'], $link['url'], isset( $link['note'] ) ? $link['note'] : '' );
		}
		$sections[ (string) $section['title'] ] = $lines;
	}
	$overflow = array();
	foreach ( isset( $kit['collections'] ) && is_array( $kit['collections'] ) ? $kit['collections'] : array() as $collection ) {
		if ( empty( $collection['postType'] ) ) {
			continue;
		}
		$limit = isset( $collection['limit'] ) ? max( 1, (int) $collection['limit'] ) : 15;
		$lines = array();
		foreach ( answerkit_llms_entries( $collection['postType'], 100 ) as $post ) {
			$url = get_permalink( $post );
			if ( ! $url || isset( $listed[ answerkit_llms_key( $url ) ] ) ) {
				continue;
			}
			$listed[ answerkit_llms_key( $url ) ] = true;
			$lines[]                              = answerkit_llms_link( get_the_title( $post ), $url, answerkit_llms_note( $post ) );
		}
		$title = ! empty( $collection['section'] ) ? (string) $collection['section'] : 'Articles';
		if ( ! isset( $sections[ $title ] ) ) {
			$sections = answerkit_llms_insert_section( $sections, $title );
		}
		$sections[ $title ] = array_merge( $sections[ $title ], array_slice( $lines, 0, $limit ) );
		$overflow           = array_merge( $overflow, array_slice( $lines, $limit ) );
	}
	if ( $overflow ) {
		$sections['Optional'] = array_merge( isset( $sections['Optional'] ) ? $sections['Optional'] : array(), $overflow );
	}
	if ( isset( $sections['Optional'] ) ) {
		$sections['Optional'] = array_slice( $sections['Optional'], 0, isset( $kit['optionalLimit'] ) ? (int) $kit['optionalLimit'] : 100 );
	}

	$out = array( '# ' . ( answerkit_llms_line( $kit['name'] ) ? answerkit_llms_line( $kit['name'] ) : 'This site' ) );
	if ( ! empty( $kit['summary'] ) ) {
		$out[] = '';
		$out[] = '> ' . answerkit_llms_line( $kit['summary'] );
	}
	if ( ! empty( $kit['details'] ) && is_array( $kit['details'] ) ) {
		$out[] = '';
		foreach ( $kit['details'] as $line ) {
			$out[] = (string) $line;
		}
	}
	foreach ( $sections as $title => $lines ) {
		if ( ! $lines ) {
			continue;
		}
		$out[] = '';
		$out[] = '## ' . $title;
		$out[] = '';
		foreach ( $lines as $line ) {
			$out[] = $line;
		}
	}
	return implode( "\n", $out ) . "\n";
}

/** A section put before "More pages" or "Optional", else at the end. */
function answerkit_llms_insert_section( $sections, $title ) {
	$out      = array();
	$inserted = false;
	foreach ( $sections as $name => $lines ) {
		if ( ! $inserted && ( 'More pages' === $name || 'Optional' === $name ) ) {
			$out[ $title ] = array();
			$inserted      = true;
		}
		$out[ $name ] = $lines;
	}
	if ( ! $inserted ) {
		$out[ $title ] = array();
	}
	return $out;
}

/** A post's own text as Markdown, its headings under its title. */
function answerkit_llms_body( $post ) {
	$previous        = isset( $GLOBALS['post'] ) ? $GLOBALS['post'] : null;
	$GLOBALS['post'] = $post;
	setup_postdata( $post );
	$html = apply_filters( 'the_content', get_the_content( null, false, $post ) );
	wp_reset_postdata();
	$GLOBALS['post'] = $previous;
	return answerkit_llms_markdown( $html );
}

/** The Markdown copy of a post or page: its title, its excerpt as written, and its text. */
function answerkit_llms_copy( $post ) {
	$title   = answerkit_llms_line( get_the_title( $post ) );
	$excerpt = answerkit_llms_note( $post );
	$body    = answerkit_llms_body( $post );
	$body    = preg_replace( '/^#\s+' . preg_quote( $title, '/' ) . '\s*\n+/u', '', $body );
	return '# ' . $title . "\n\n" . ( '' !== $excerpt ? '> ' . $excerpt . "\n\n" : '' ) . trim( $body ) . "\n";
}

/** llms-full.txt: the key pages' text Answerkit keeps, then the posts in full, newest first (at most 400 kB). */
function answerkit_llms_full() {
	$kit    = answerkit_llms_kit();
	$stored = answerkit_llms_stored();
	$out    = '# ' . answerkit_llms_line( $kit['name'] ) . "\n\n";
	if ( ! empty( $kit['summary'] ) ) {
		$out .= '> ' . answerkit_llms_line( $kit['summary'] ) . "\n\n";
	}
	if ( ! empty( $stored['full'] ) && is_string( $stored['full'] ) ) {
		$out .= trim( $stored['full'] ) . "\n\n";
	}
	foreach ( answerkit_llms_entries( 'post', 50 ) as $post ) {
		$body  = preg_replace_callback(
			'/^(#{1,6})\s+/m',
			function ( $heading ) {
				return str_repeat( '#', min( 6, max( 3, strlen( $heading[1] ) + 2 ) ) ) . ' ';
			},
			answerkit_llms_body( $post )
		);
		$block = '## ' . answerkit_llms_line( get_the_title( $post ) ) . "\n\nSource: " . get_permalink( $post ) . "\n\n" . trim( $body ) . "\n\n";
		if ( strlen( $out ) + strlen( $block ) > 400000 ) {
			break;
		}
		$out .= $block;
	}
	return trim( $out ) . "\n";
}

/* ---------- Serving them ---------- */

/** The request's path under the site's home ("llms.txt", "2026/12/a-post.md"). */
function answerkit_llms_request_path() {
	$request = isset( $_SERVER['REQUEST_URI'] ) ? wp_unslash( $_SERVER['REQUEST_URI'] ) : '';
	$path    = (string) wp_parse_url( $request, PHP_URL_PATH );
	$home    = (string) wp_parse_url( home_url( '/' ), PHP_URL_PATH );
	if ( '' !== $home && 0 === strpos( $path, $home ) ) {
		$path = substr( $path, strlen( $home ) );
	}
	return ltrim( rawurldecode( $path ), '/' );
}

/** The published, public post or page whose address is this path with ".md" taken off; null when there's none. */
function answerkit_llms_post_at( $path ) {
	$address = home_url( '/' . preg_replace( '/\.md$/i', '', $path ) );
	foreach ( array( trailingslashit( $address ), untrailingslashit( $address ) ) as $candidate ) {
		$id = url_to_postid( $candidate );
		if ( $id ) {
			$post = get_post( $id );
			if ( $post && 'publish' === $post->post_status && '' === $post->post_password && is_post_type_viewable( $post->post_type ) ) {
				return $post;
			}
		}
	}
	return null;
}

function answerkit_llms_send( $text, $type, $cache = true ) {
	if ( ! $cache && ! defined( 'DONOTCACHEPAGE' ) ) {
		define( 'DONOTCACHEPAGE', true );
	}
	status_header( 200 );
	header( 'Content-Type: ' . $type . '; charset=utf-8' );
	header( 'X-Robots-Tag: noindex' );
	if ( ! $cache ) {
		header( 'Vary: Accept' );
	}
	echo $text; // phpcs:ignore WordPress.Security.EscapeOutput -- plain text, not HTML.
	exit;
}

/** /llms.txt, /llms-full.txt and every post's address with ".md" added, answered before WordPress looks for a page. */
function answerkit_llms_route( $wp ) {
	$path = answerkit_llms_request_path();
	if ( 'llms.txt' === $path ) {
		if ( answerkit_llms_other_maker() ) {
			return;
		}
		answerkit_llms_send( answerkit_llms_text(), 'text/plain' );
	}
	if ( 'llms-full.txt' === $path ) {
		answerkit_llms_send( answerkit_llms_full(), 'text/plain' );
	}
	if ( preg_match( '/\.md$/i', $path ) && strlen( $path ) > 3 ) {
		$post = answerkit_llms_post_at( $path );
		if ( $post ) {
			answerkit_llms_send( answerkit_llms_copy( $post ), 'text/markdown' );
		}
	}
}
add_action( 'parse_request', 'answerkit_llms_route', 1 );

/** A post's own address, asked for as Markdown (Accept: text/markdown): its copy, never cached for browsers. */
function answerkit_llms_negotiate() {
	$accept = isset( $_SERVER['HTTP_ACCEPT'] ) ? strtolower( wp_unslash( $_SERVER['HTTP_ACCEPT'] ) ) : '';
	if ( false === strpos( $accept, 'text/markdown' ) || ! is_singular() ) {
		return;
	}
	$post = get_queried_object();
	if ( $post instanceof WP_Post && '' === $post->post_password && 'publish' === $post->post_status ) {
		answerkit_llms_send( answerkit_llms_copy( $post ), 'text/markdown', false );
	}
}
add_action( 'template_redirect', 'answerkit_llms_negotiate', 0 );

/** Each post and page names its copy, as llmstxt.org suggests. */
function answerkit_llms_head_link() {
	if ( ! is_singular() || ! get_option( 'permalink_structure' ) ) {
		return;
	}
	$post = get_queried_object();
	if ( ! $post instanceof WP_Post || 'publish' !== $post->post_status || '' !== $post->post_password ) {
		return;
	}
	$copy = untrailingslashit( get_permalink( $post ) ) . '.md';
	echo '<link rel="alternate" type="text/markdown" href="' . esc_url( $copy ) . '" />' . "\n";
}
add_action( 'wp_head', 'answerkit_llms_head_link' );

/* ---------- Answerkit's connection ---------- */

/** What's here: the plugin's version, whether it serves llms.txt, what Answerkit last sent. */
function answerkit_llms_rest_get() {
	$stored = answerkit_llms_stored();
	return rest_ensure_response(
		array(
			'plugin'  => ANSWERKIT_LLMS_VERSION,
			'serving' => null === answerkit_llms_other_maker(),
			'other'   => answerkit_llms_other_maker(),
			'kitHash' => isset( $stored['kitHash'] ) ? $stored['kitHash'] : null,
			'updated' => isset( $stored['updated'] ) ? $stored['updated'] : null,
			'llms'    => home_url( '/llms.txt' ),
		)
	);
}

/** Answerkit's part, sent through the site's REST API by a user who can edit others' posts. */
function answerkit_llms_rest_post( WP_REST_Request $request ) {
	$kit  = $request->get_param( 'kit' );
	$full = $request->get_param( 'full' );
	if ( ! is_array( $kit ) || empty( $kit['name'] ) || ! is_string( $kit['name'] ) ) {
		return new WP_Error( 'answerkit_llms_kit', 'The kit\'s part needs a name.', array( 'status' => 400 ) );
	}
	if ( null !== $full && ( ! is_string( $full ) || strlen( $full ) > 1000000 ) ) {
		return new WP_Error( 'answerkit_llms_full', 'The key pages\' text should be text under 1 MB.', array( 'status' => 400 ) );
	}
	// The kit's own fingerprint of what it sent, so it can tell next time whether anything changed.
	$given = (string) $request->get_param( 'hash' );
	$hash  = preg_match( '/^[a-f0-9]{64}$/', $given ) ? $given : hash( 'sha256', wp_json_encode( $kit ) . "\n" . (string) $full );
	update_option(
		ANSWERKIT_LLMS_OPTION,
		array(
			'kit'     => $kit,
			'full'    => $full,
			'kitHash' => $hash,
			'updated' => gmdate( 'c' ),
		),
		false
	);
	return rest_ensure_response( array( 'saved' => true, 'kitHash' => $hash ) );
}

function answerkit_llms_rest_routes() {
	$allowed = function () {
		return current_user_can( 'edit_others_posts' );
	};
	register_rest_route(
		'answerkit/v1',
		'/llms',
		array(
			array(
				'methods'             => 'GET',
				'callback'            => 'answerkit_llms_rest_get',
				'permission_callback' => $allowed,
			),
			array(
				'methods'             => 'POST',
				'callback'            => 'answerkit_llms_rest_post',
				'permission_callback' => $allowed,
			),
		)
	);
}
add_action( 'rest_api_init', 'answerkit_llms_rest_routes' );

/** On the Plugins screen: where the files are. */
function answerkit_llms_plugin_links( $links ) {
	$links[] = '<a href="' . esc_url( home_url( '/llms.txt' ) ) . '">llms.txt</a>';
	return $links;
}
add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), 'answerkit_llms_plugin_links' );
