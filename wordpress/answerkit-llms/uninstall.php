<?php
/**
 * Deleting the plugin deletes what it kept: one option. It added no
 * tables, rewrite rules or scheduled tasks, so nothing else is left.
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

delete_option( 'answerkit_llms' );

if ( is_multisite() ) {
	foreach ( get_sites( array( 'fields' => 'ids', 'number' => 0 ) ) as $site_id ) {
		delete_blog_option( $site_id, 'answerkit_llms' );
	}
}
