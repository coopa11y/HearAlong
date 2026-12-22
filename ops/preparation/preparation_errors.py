"""Exceptions shared by preparation validation and artifact publication."""


class PreparationError(RuntimeError):
    pass


class PreparationDeferred(PreparationError):
    """The renderer or its policy could not complete; do not reject the release."""
