mod moves;
pub mod persistence;
pub mod error;
pub mod frontmatter;
pub mod markdown;
pub mod models;
pub mod vault;
mod vault_location;
pub use vault_location::default_vault_path;

pub use error::{CoreError, CoreResult};
pub use frontmatter::{
    extract_aliases, extract_appearance, extract_frontmatter_tags, parse_frontmatter,
    serialize_frontmatter,
};
pub use markdown::{count_words_mixed, parse_markdown_body, rewrite_wikilinks, slugify};
pub use models::*;
pub use vault::{
    derive_note_title, ensure_md_ext, normalize_rel_path, sanitize_filename, Vault,
    DATABASE_MANIFEST, META_DIR,
};
