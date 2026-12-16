pub fn api_value() -> i32 {
    9
}

#[cfg(test)]
mod tests {
    #[test]
    fn api_integration() {
        assert_eq!(super::api_value(), 9);
    }
}
