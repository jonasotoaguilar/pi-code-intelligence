pub fn widget_value() -> i32 {
    7
}

#[cfg(test)]
mod tests {
    #[test]
    fn widget_component() {
        assert_eq!(super::widget_value(), 7);
    }
}
