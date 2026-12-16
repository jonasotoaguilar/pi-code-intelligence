use crate::chain_b::b_value;

pub fn chain_a_value() -> i32 {
    b_value() + 1
}

#[cfg(test)]
mod tests {
    #[test]
    fn chain_indirect() {
        assert_eq!(super::chain_a_value(), 5);
    }
}
