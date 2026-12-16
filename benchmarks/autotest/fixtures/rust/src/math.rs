pub fn direct_value() -> i32 {
    3
}

#[cfg(test)]
mod tests {
    #[test]
    fn math_direct() {
        assert_eq!(super::direct_value(), 3);
    }
}
