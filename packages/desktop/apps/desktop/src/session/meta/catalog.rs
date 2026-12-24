//! Row lookup and family costs for a large session catalog.

pub use hittab_runtime::catalog::*;

pub(crate) static CATALOG: hittab_kernel::Slot<Catalog> = hittab_kernel::Slot::new();
